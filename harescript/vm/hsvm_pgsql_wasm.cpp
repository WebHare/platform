#pragma GCC diagnostic ignored "-Wuninitialized"

//---------------------------------------------------------------------------
#include <harescript/vm/allincludes.h>

//---------------------------------------------------------------------------

#include "hsvm_pgsql_wasm.h"
#include "hsvm_pgsql_protocol.h"
#include <harescript/vm/hsvm_context.h>
#include <harescript/vm/hsvm_sqlinterface.h>
#include <harescript/vm/errors.h>
#include <harescript/vm/hsvm_dllinterface.h>
#include <harescript/vm/hsvm_sqllib.h>
#include <harescript/vm/baselibs.h>
#include <blex/unicode.h>
#include <string_view>
#include <optional>
#include <limits>
#include <iomanip>
#include <variant>
#include <poll.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#endif // __EMSCRIPTEN__


#ifdef SHOW_PGSQL
 #define PQ_PRINT(x) DEBUGPRINT("PSQL: " << x)
 #define PQ_ONLY(x) DEBUGONLY(x)
 #define PQ_ONLYRAW(x) DEBUGONLYARG(x)
#else
 #define PQ_PRINT(x) BLEX_NOOP_STATEMENT
 #define PQ_ONLY(x) BLEX_NOOP_STATEMENT
 #define PQ_ONLYRAW(x)
#endif

// Disable dollar-in-identifier-extension warning (needed for EM_ASM) for clang and gcc
#ifdef __clang__
 #pragma clang diagnostic ignored "-Wdollar-in-identifier-extension"
#endif

/* This driver uses the binary representation for sending and receiving
   variables (for sending this can be chosen per-variable, but for results
   no fine-grained control is possible. Binary was chosen as no charset encoding
   problems arise there)

   The description for known OIDs can be found in
   https://github.com/postgres/postgres/blob/master/src/include/catalog/pg_type.dat

   Examples for decoding them can be found in the libpqtypes library, can be
   found at: http://pgfoundry.org/projects/libpqtypes/
*/

namespace HareScript
{
namespace SQLLib
{
namespace PGSQL
{

using namespace std::literals::string_view_literals;


inline std::string HSVM_GetStringCell(HSVM *hsvm, HSVM_VariableId id_get, HSVM_ColumnId colid)
{
        HSVM_VariableId var = HSVM_RecordGetRef(hsvm, id_get, colid);
        if (!var || HSVM_GetType(hsvm, var) != HSVM_VAR_String)
            return "";
        return HSVM_StringGetSTD(hsvm, var);
}

inline void HSVM_SetStringCell(HSVM *hsvm, HSVM_VariableId id_set, HSVM_ColumnId colid, std::string const &value)
{
        HSVM_VariableId var = HSVM_RecordCreate(hsvm, id_set, colid);
        HSVM_StringSetSTD(hsvm, var, value);
}

inline void HSVM_SetIntegerCell(HSVM *hsvm, HSVM_VariableId id_set, HSVM_ColumnId colid, int value)
{
        HSVM_VariableId var = HSVM_RecordCreate(hsvm, id_set, colid);
        HSVM_IntegerSet(hsvm, var, value);
}


PGSQLWasmTransactionDriver::PGSQLWasmTransactionDriver(HSVM *_vm, PGSQLWasmTransactionDriver::Options const &options)
: PGSQLTransactionDriverBase(_vm, options)
, connection_id(0)
, saved_connection_id(0)
{
}

EM_JS(void, supportClosePgDriver, (PGSQLWasmTransactionDriver *driver, int32_t trans_id), {
        Module.closePgDriver(driver, trans_id);
});

PGSQLWasmTransactionDriver::~PGSQLWasmTransactionDriver()
{
        supportClosePgDriver(this, this->sqllib_transid);
}

EM_ASYNC_JS(void, supportPrepareForQuery, (int32_t trans_id, int32_t *webhare_blob_oid, int32_t *webhare_blobarray_oid), {
        await Module.prepareForPgQuery(trans_id, webhare_blob_oid, webhare_blobarray_oid);
});

EM_JS(uint32_t, supportGetPgConnectionId, (int32_t trans_id), {
        return Module.getPgConnectionId(trans_id);
});

// Prepared statement names must be unique per connection, and VMs in the same process share connections
EM_JS(uint32_t, supportGetUniquePgStatementId, (), {
        return Module.getUniquePgStatementId();
});

/** The JavaScript side runs this driver on the connection of its code context at the time of the query, which may change
    (runInSeparateWork, a reopened primary). Prepared statements only exist on the connection that prepared them.
*/
void PGSQLWasmTransactionDriver::SelectConnection()
{
        uint32_t new_connection_id = supportGetPgConnectionId(this->sqllib_transid);
        if (new_connection_id == this->connection_id)
            return;

        if (new_connection_id == this->saved_connection_id)
        {
                std::swap(this->prepared_statements, this->saved_prepared_statements);
                std::swap(this->connection_id, this->saved_connection_id);
        }
        else
        {
                this->saved_prepared_statements = std::move(this->prepared_statements);
                this->prepared_statements.clear();
                this->saved_connection_id = this->connection_id;
                this->connection_id = new_connection_id;
        }
}

void PGSQLWasmTransactionDriver::PrepareForQuery()
{
        if (!this->webhare_blob_oid)
            supportPrepareForQuery(this->sqllib_transid, &webhare_blob_oid, &webhare_blobarray_oid);
}

EM_JS(bool, supportIsWorkOpen, (int32_t trans_id), {
        return Module.isPgWorkOpen(trans_id);
});

bool PGSQLWasmTransactionDriver::IsWorkOpen()
{
        return supportIsWorkOpen(this->sqllib_transid);
}

void PGSQLWasmTransactionDriver::SetWorkOpen(bool)
{
        ThrowVMRuntimeError(Error::Codes::InternalError, "SetWorkOpen is not supported in PGSQLWasmTransactionDriver");
}

void PGSQLWasmTransactionDriver::AwaitPendingQueries()
{
        // Implementation for awaiting delayed queries in WASM
}

EM_JS(void, supportSendPgQuery, (int32_t trans_id, void *query, unsigned length), {
        Module.sendPgQuery(trans_id, query, length);
});
std::unique_ptr< QueryResult > PGSQLWasmTransactionDriver::ExecQuery(Query &query, bool asyncresult)
{
        SelectConnection();
        query.params.Finalize();

#ifdef DUMP_BINARY_ENCODING
        PQ_ONLY(
                for (unsigned i = 0; i < query.params.types.size(); ++i)
                {
                        PQ_PRINT(" param " << i << ": type: " << query.params.types[i] << " len " << query.params.lengths[i] << " format " << query.params.formats[i] << " data: " << (query.params.dataptrs[i] ? "" : "nullptr"));
                        if (query.params.dataptrs[i] && query.params.lengths[i] > 0)
                                DumpPacket(query.params.lengths[i], query.params.dataptrs[i]);
                }
        );
#endif

        PQ_PRINT("Wait last result");

        /* We can't send a query if the previous one is still in flight, so we need to
           retrieve the results first. Return immediately if an error was returned by
           that query
        */
        if (PGSQLWasmTransactionDriver::GetLastResult().second)
            return std::unique_ptr< QueryResult >();

        const bool fullstacktrace = false;
        std::vector< StackTraceElement > elements;

        std::string logprefix;
        if (logstacktraces > 0 || logcommands > 0)
        {
                logprefix = "/*whlog:t[";

                vm->GetStackTrace(&elements, true, fullstacktrace);

                int32_t eltcount = 0;
                for (auto itr: elements)
                {
                        if (eltcount == logstacktraces)
                             break;
                        if (eltcount++)
                            logprefix += ",";
                        logprefix += itr.filename + "#" + Blex::AnyToString(itr.position.line) + "#" + Blex::AnyToString(itr.position.column) + "(" + itr.func + ")";
                }
                logprefix += "]*/";
        }

        std::string prep_name;
        bool should_prepare = false;

        if (!query.querystr.empty() && logprefix.empty() && (query.querystr.compare(0, 7, "SELECT "sv) == 0 || query.querystr.compare(0, 7, "INSERT "sv) == 0))
        {
                Blex::SHA1 sha1;
                sha1.Process(query.querystr.c_str(), query.querystr.size() + 1);
                if (query.params.types.size())
                    sha1.Process(query.params.types.data(), query.params.types.size() * sizeof(query.params.types[0]));
                std::string hash = sha1.FinalizeHash().stl_str();

                PreparedStatement &prep = prepared_statements[hash];
                if (prep.use < 16 && ++prep.use == 16)
                {
                        std::string name = "prep_" + Blex::AnyToString(supportGetUniquePgStatementId());
                        should_prepare = true;
                        prep.name = name;
                        prep.querystr = query.querystr;
                }
                prep_name = prep.name;
        }

        PQ_PRINT("logcommands");

        if (logcommands != 0)
        {
                HSVM_OpenFunctionCall(*vm, 2);
                HSVM_IntegerSet(*vm, HSVM_CallParam(*vm, 0), sqllib_transid);

                VarId lastcommand = HSVM_CallParam(*vm, 1);
                HSVM_SetDefault(*vm, lastcommand, HSVM_VAR_Record);
                HSVM_VariableId var_query = HSVM_RecordCreate(*vm, lastcommand, HSVM_GetColumnId(*vm, "QUERY"));
                HSVM_StringSetSTD(*vm, var_query, query.querystr);
                HSVM_VariableId var_stacktrace = HSVM_RecordCreate(*vm, lastcommand, HSVM_GetColumnId(*vm, "STACKTRACE"));
                GetVMStackTraceFromElements(vm, var_stacktrace, elements, fullstacktrace);

                const HSVM_VariableType args[2] = { HSVM_VAR_Integer, HSVM_VAR_Record };
                int obj = HSVM_CallFunction(*vm, "wh::dbase/postgresql.whlib", "__HandleRunCommand", 0, 2, args);
                if (obj)
                    HSVM_CloseFunctionCall(*vm);
                else
                    return std::unique_ptr< QueryResult >();
        }

        {
                std::string querystr = logprefix.empty() ? query.querystr : logprefix + query.querystr;
                bool must_parse = prep_name.empty() || should_prepare;
                unsigned idx = BuildExtendedQueryMessages(query, querystr, prep_name, must_parse);
                Blex::PodVector< char > &fullquerybuf = query.fullquerybuf;

                supportSendPgQuery(this->sqllib_transid, fullquerybuf.data(), idx);
        }

        std::unique_ptr< QueryResult > retval;
        if (!asyncresult)
            retval = GetLastResult().first;

        return retval;
}

EM_ASYNC_JS(bool, supportWaitForResult, (int32_t trans_id, char **data, unsigned *len, int32_t timeout_secs), {
  return Module.getPgResult(trans_id, data, len, timeout_secs);
});



std::unique_ptr< QueryResult > PGSQLWasmTransactionDriver::WaitForResult() {
        char *data = nullptr;
        unsigned len = 0;
        PQ_PRINT(" T" << sqllib_transid << " WaitForResult start");
        supportWaitForResult(this->sqllib_transid, &data, &len, command_timeout_secs);
        PQ_PRINT(" T" << sqllib_transid << " WaitForResult end, len: " << len);

        if (!len)
            return std::unique_ptr< QueryResult >();

        return std::unique_ptr< QueryResult >(new ProtocolQueryResult(data, len));
}

std::pair< std::unique_ptr< QueryResult >, bool > PGSQLWasmTransactionDriver::GetLastResult()
{
        std::unique_ptr< QueryResult > lastres;
        bool goterror = false;

        // Read results until the PQgetResult returns nullptr, return the last one
        while (true)
        {
                std::unique_ptr< QueryResult > res(WaitForResult());
                PQ_PRINT("T " << sqllib_transid << " WaitForResult returned " << (res ? "a result" : "nullptr"));
                if (!res.get())
                    break;

                if (goterror)
                    continue;

                if (!CheckProtocolResultStatus(res))
                {
                        goterror = true;
                        lastres.reset();
                }
                else
                    lastres = std::move(res);
        }

        return std::make_pair(std::move(lastres), goterror);
}

EM_JS(void, supportInitPgDriver, (PGSQLWasmTransactionDriver *driver, int32_t trans_id, bool isprimary), {
  Module.initPgDriver(driver, trans_id, isprimary);
});

void PGSQL_Connect(HSVM *hsvm, HSVM_VariableId id_set)
{
        HSVM_ColumnId col_name = HSVM_GetColumnId(hsvm, "NAME");
        HSVM_ColumnId col_value = HSVM_GetColumnId(hsvm, "VALUE");

        std::vector< std::string > strings;

        bool isprimary = HSVM_BooleanGet(hsvm, HSVM_Arg(1));

        std::string blobfolder;
        int32_t logstacktraces = 0;

        PQ_PRINT("PGSQL_Connect");

        unsigned len = HSVM_ArrayLength(hsvm, HSVM_Arg(0));
        for (unsigned idx = 0; idx < len; ++idx)
        {
                HSVM_VariableId elt = HSVM_ArrayGetRef(hsvm, HSVM_Arg(0), idx);

                std::string name = HSVM_GetStringCell(hsvm, elt, col_name);
                std::string value = HSVM_GetStringCell(hsvm, elt, col_value);

                if (name.compare(0, 8, "webhare:"sv) == 0)
                {
                        PQ_PRINT(" wh-specific: " << name);
                        if (name == "webhare:blobfolder")
                            blobfolder = value;
                        else if (name == "webhare:logstacktraces")
                            logstacktraces = Blex::DecodeSignedNumber< int32_t >(value, 10);
                        else
                        {
                                HSVM_ThrowException(hsvm, ("Unknown webhare-specific parameter '" + name + "'").c_str());
                                return;
                        }
                        continue;
                }
        }

        auto options = PGSQLWasmTransactionDriver::Options(); // value-initialize the options
        options.blobfolder = blobfolder;
        options.logstacktraces = logstacktraces;

        std::unique_ptr< PGSQLWasmTransactionDriver > driver(new PGSQLWasmTransactionDriver(hsvm, options));
        int32_t trans_id = GetVirtualMachine(hsvm)->GetSQLSupport().RegisterTransaction(std::move(driver));
        supportInitPgDriver(driver.get(), trans_id, isprimary);

        HSVM_SetDefault(hsvm, id_set, HSVM_VAR_Record);
        HSVM_IntegerSet(hsvm, HSVM_RecordCreate(hsvm, id_set, HSVM_GetColumnId(hsvm, "ID")), trans_id);
        HSVM_IntegerSet(hsvm, HSVM_RecordCreate(hsvm, id_set, HSVM_GetColumnId(hsvm, "PID")), 0);
}

} // End of namespace PGSQLWasm
} // End of namespace SQLLib
} // End of namespace HareScript


//---------------------------------------------------------------------------
extern "C"
{

BLEXLIB_PUBLIC int PGSQLEntryPoint(HSVM_RegData *regdata,void*)
{
        using namespace HareScript::SQLLib::PGSQL;

        PGSQLRegisterSharedFunctions(regdata);

        HSVM_RegisterFunction(regdata, "__PGSQL_CONNECT::R:RAB", PGSQL_Connect);

        return 1;
}

} //end extern "C"
