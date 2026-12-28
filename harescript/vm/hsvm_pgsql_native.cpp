#pragma GCC diagnostic ignored "-Wuninitialized"

//---------------------------------------------------------------------------
#include <harescript/vm/allincludes.h>

//---------------------------------------------------------------------------

#include "hsvm_pgsql_native.h"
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

#ifdef SHOW_PGSQL
 #define PQ_PRINT(x) DEBUGPRINT("PSQL: " << x)
 #define PQ_ONLY(x) DEBUGONLY(x)
 #define PQ_ONLYRAW(x) DEBUGONLYARG(x)
#else
 #define PQ_PRINT(x) BLEX_NOOP_STATEMENT
 #define PQ_ONLY(x) BLEX_NOOP_STATEMENT
 #define PQ_ONLYRAW(x)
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

PGSQLNativeTransactionDriver::PGSQLNativeTransactionDriver(HSVM *_vm, PGconn *_conn, PGSQLNativeTransactionDriver::Options const &options)
: PGSQLTransactionDriverBase(_vm, options)
, conn(_conn)
, prepared_statements_counter(0)
, remote(false)
, isworkopen(false)
{
        PQsetNoticeReceiver(conn, &NoticeReceiverCallback, this);
        cancel.reset(PQgetCancel(conn));
}

PGSQLNativeTransactionDriver::~PGSQLNativeTransactionDriver()
{
        cancel.reset();
        PQfinish(conn);
}

int PGSQLNativeTransactionDriver::GetBackendPid()
{
        return PQbackendPID(conn);
}

bool PGSQLNativeTransactionDriver::IsWorkOpen()
{
        return isworkopen;
}

void PGSQLNativeTransactionDriver::SetWorkOpen(bool open)
{
        isworkopen = open;
}

void PGSQLNativeTransactionDriver::SetRemoteMode(bool newremote)
{
        if (newremote == remote)
            return;

        // Process the results of queries still in flight on the current connection first
        AwaitPendingQueries();

        if (newremote)
        {
                if (vm->is_unwinding) // a pending query failed, stay on our own connection
                    return;
        }
        else
        {
                // Always go back to our own connection, also when a pending result reported an error (the JavaScript
                // work is gone after this, so its results can't be processed anymore)
                remote_result.reset();
        }

        PQ_PRINT("Switching to " << (newremote ? "remote" : "local") << " mode");
        remote = newremote;
}

std::unique_ptr< QueryResult > PGSQLNativeTransactionDriver::ExecRemoteQuery(Query &query, std::string const &querystr, bool asyncresult)
{
        /* Prepared statements aren't used, they only exist on the connection that prepared them. Results arrive
           synchronously, they're kept in remote_result until GetLastResult picks them up so errors are reported at
           the same moment as for queries on our own connection
        */
        BuildExtendedQueryMessages(query, querystr, std::string(), true);

        PQ_PRINT("Execute remote" << (asyncresult ? " async" : "") << " query: " << querystr);

        HSVM_OpenFunctionCall(*vm, 2);
        HSVM_IntegerSet(*vm, HSVM_CallParam(*vm, 0), sqllib_transid);
        HSVM_StringSet(*vm, HSVM_CallParam(*vm, 1), query.fullquerybuf.begin(), query.fullquerybuf.end());

        const HSVM_VariableType args[2] = { HSVM_VAR_Integer, HSVM_VAR_String };
        HSVM_VariableId retval = HSVM_CallFunction(*vm, "wh::dbase/postgresql.whlib", "__SendRemotePGMessages", HSVM_VAR_String, 2, args);
        if (!retval)
            return std::unique_ptr< QueryResult >(); // exception was thrown

        char const *begin, *end;
        HSVM_StringGet(*vm, retval, &begin, &end);
        unsigned len = end - begin;
        char *data = static_cast< char * >(malloc(len ? len : 1));
        if (!data)
            throw std::bad_alloc();
        std::copy(begin, end, data);
        HSVM_CloseFunctionCall(*vm);

        // ProtocolQueryResult takes ownership of data
        remote_result.reset(new ProtocolQueryResult(data, len));

        if (asyncresult)
            return std::unique_ptr< QueryResult >();
        return GetLastResult().first;
}

std::unique_ptr< QueryResult > PGSQLNativeTransactionDriver::ExecQuery(Query &query, bool asyncresult)
{
        query.params.Finalize();

#ifdef DUMP_BINARY_ENCODING
        PQ_ONLY(
                for (unsigned i = 0; i < query.params.types.size(); ++i)
                {
                        PQ_PRINT(" param " << i << ": type: " << query.params.types[i] << " len " << query.params.lengths[i] << " format " << query.params.formats[i] << " data: " << (query.params.dataptrs[i] ? "" : "nullptr"));
                        if (query.params.dataptrs[i] && query.params.lengths[i] > 0)
                                Blex::DumpPacket(query.params.lengths[i], query.params.dataptrs[i]);
                }
        );
#endif

        /* We can't send a query if the previous one is still in flight, so we need to
           retrieve the results first. Return immediately if an error was returned by
           that query
        */
        if (PGSQLNativeTransactionDriver::GetLastResult().second)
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

        Blex::SHA1 sha1;
        sha1.Process(query.querystr.c_str(), query.querystr.size() + 1);
        if (query.params.types.size())
            sha1.Process(query.params.types.data(), query.params.types.size() * sizeof(query.params.types[0]));
        std::string hash = sha1.FinalizeHash().stl_str();

        PreparedStatement &prep = prepared_statements[hash];
        if (!remote && prep.use < 16 && (query.querystr.compare(0, 7, "SELECT "sv) == 0 || query.querystr.compare(0, 7, "INSERT "sv) == 0) && logprefix.empty())
        {
                if (++prep.use == 16)
                {
                        std::string name = "prep_" + Blex::AnyToString(++prepared_statements_counter);
                        PQ_PRINT("Preparing statement '" << name << "' for query " << query.querystr);
                        PGPtr< PGresult > res(PQprepare(
                                conn,
                                name.c_str(),
                                query.querystr.c_str(),
                                query.params.types.size(),
                                query.params.types.begin()));

                        if (res)
                        {
                                auto result = PQresultStatus(res.get());
                                if (result == PGRES_COMMAND_OK)
                                {
                                        PQ_PRINT("Prepare ok");
                                        prep.name = name;
                                        prep.querystr = query.querystr;
                                }
                                else
                                {
                                        PQ_PRINT("Prepare failed");
                                }
                        }
                }
        }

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

        if (remote)
            return ExecRemoteQuery(query, logprefix.empty() ? query.querystr : logprefix + query.querystr, asyncresult);

        int res = 0;
        if (!prep.name.empty() && logprefix.empty())
        {
                PQ_PRINT("Execute"<<(asyncresult?" async":"") << " prepared statement " << prep.name << ": " << prep.querystr);
                res = PQsendQueryPrepared(
                    conn,
                    prep.name.c_str(),
                    query.params.types.size(),
                    query.params.dataptrs.begin(),
                    query.params.lengths.begin(),
                    query.params.formats.begin(),
                    !query.astext);
        }
        else
        {
                PQ_PRINT("Execute"<<(asyncresult?" async":"") << " query: " << query.querystr);
                res = PQsendQueryParams(
                    conn,
                    logprefix.empty() ? query.querystr.c_str() : (logprefix + query.querystr).c_str(),
                    query.params.types.size(),
                    query.params.types.begin(),
                    query.params.dataptrs.begin(),
                    query.params.lengths.begin(),
                    query.params.formats.begin(),
                    !query.astext);
        }


        if (!res)
        {
                HSVM_ThrowException(*vm, ("Fatal error returned: " + std::string(PQerrorMessage(conn))).c_str());
                return std::unique_ptr< QueryResult >();
        }

        std::unique_ptr< QueryResult > retval;
        if (!asyncresult)
            retval = GetLastResult().first;

        return retval;
}

bool PGSQLNativeTransactionDriver::CheckResultStatus(std::unique_ptr< NativeQueryResult > const &res)
{
        if (!res)
        {
                HSVM_ThrowException(*vm, ("Fatal error returned: " + std::string(PQerrorMessage(conn))).c_str());
                return false;
        }

        // Clear the result when exiting this function
        auto result = res->GetResultStatus();

        switch (result)
        {
                case PGRES_EMPTY_QUERY:
                {
                        HSVM_ThrowException(*vm, "Empty query string");
                        return false;
                } break;
                case PGRES_COPY_OUT:
                case PGRES_COPY_IN:
                case PGRES_COPY_BOTH:
                {
                        HSVM_ThrowException(*vm, "COPY streaming is not supported");
                        return false;
                }
                case PGRES_BAD_RESPONSE:
                {
                        HSVM_ThrowException(*vm, "Bad response from the server");
                        return false;
                } break;
                case PGRES_FATAL_ERROR:
                {
                        PQ_PRINT("Got fatal error: " << res->GetErrorMessage());
                        if (HandleMessage(*res) && !vm->is_unwinding)
                            HSVM_ThrowException(*vm, ("Fatal error returned: " + res->GetErrorMessage()).c_str());
                        return !vm->is_unwinding;
                } break;
                case PGRES_NONFATAL_ERROR:
                {
                        PQ_PRINT("Got non-fatal error: " << res->GetErrorMessage());
                        if (HandleMessage(*res) && !vm->is_unwinding)
                            HSVM_ThrowException(*vm, ("Non-fatal error returned: " + res->GetErrorMessage()).c_str());
                        return !vm->is_unwinding;
                } break;
                case PGRES_COMMAND_OK:
                case PGRES_SINGLE_TUPLE:
                case PGRES_TUPLES_OK:
                {
                        if (PQstatus(conn) == CONNECTION_BAD)
                        {
                                HSVM_ThrowException(*vm, "The connection to the database isn't healthy anymore");
                                return false;
                        }
                } break;
                default:
                {
                        HSVM_ThrowException(*vm, "Unknown response code received");
                        return false;
                } break;
        }

        return true;
}

bool PGSQLNativeTransactionDriver::WaitForResult()
{
        if (HSVM_TestMustAbort(*vm))
            return false;

        int sock = PQsocket(conn);
        if (sock < 0)
            return true;

        // check shouldabort every 100ms
        int32_t counter = 0;
        while (true)
        {
                PQconsumeInput(conn);
                if (!PQisBusy(conn))
                    return true;

                pollfd input_fd;
                input_fd.fd = sock;
                input_fd.events = POLLERR | POLLIN;
                input_fd.revents = 0;

                // wait max 100ms
                int res = poll(&input_fd, 1, 100);
                if (res != 0)
                    return true;

                if (HSVM_TestMustAbort(*vm))
                {
                        char errbuf[256];
                        PQcancel(cancel.get(), errbuf, sizeof(errbuf));
                        return false;
                }

                if (counter >= command_timeout_secs * 10)
                {
                        /* Cancel the command and read away its results (the expected 'canceling statement due
                           to user request' error) here. Otherwise the next command (usually a ROLLBACK) would
                           report that error instead of being sent.
                        */
                        std::string error = "PostgreSQL command timeout after " + Blex::AnyToString(command_timeout_secs) + " seconds";
                        bool recovered = CancelAndDiscardResults();
                        if (HSVM_TestMustAbort(*vm)) // aborted while waiting for the cancel, don't throw into an aborting VM
                            return false;
                        if (!recovered)
                            error += ", and the connection could not be recovered";
                        HSVM_ThrowException(*vm, error.c_str());
                        return false;
                }

                ++counter;
        }
}

bool PGSQLNativeTransactionDriver::CancelAndDiscardResults()
{
        char errbuf[256];
        if (!PQcancel(cancel.get(), errbuf, sizeof(errbuf)))
        {
                // No cancel was delivered, so waiting for the command to finish would just extend the timeout
                PQ_PRINT("Cancel request failed: " << errbuf);
                return false;
        }

        int sock = PQsocket(conn);
        if (sock < 0)
            return false;

        // Give the server max 10 seconds to process the cancel request. Count elapsed time, not idle polls, so a server
        // that keeps sending data can't extend the wait
        Blex::DateTime deadline = Blex::DateTime::Now() + Blex::DateTime::Seconds(10);
        while (true)
        {
                if (!PQconsumeInput(conn))
                    return false;

                if (!PQisBusy(conn))
                {
                        PGPtr< PGresult > res(PQgetResult(conn));
                        if (!res)
                            return true;

                        PQ_PRINT("Discarding result of cancelled command, status: " << PQresStatus(PQresultStatus(res.get())));
                        continue;
                }

                pollfd input_fd;
                input_fd.fd = sock;
                input_fd.events = POLLERR | POLLIN;
                input_fd.revents = 0;

                poll(&input_fd, 1, 100);

                // Don't keep a VM that must abort waiting for the server, also not while data keeps coming in
                if (HSVM_TestMustAbort(*vm) || Blex::DateTime::Now() >= deadline)
                    return false;
        }
}

std::pair< std::unique_ptr< QueryResult >, bool > PGSQLNativeTransactionDriver::GetLastResult()
{
        if (remote)
        {
                std::unique_ptr< QueryResult > res = std::move(remote_result);
                if (!res)
                    return std::make_pair(std::unique_ptr< QueryResult >(), false);
                if (!CheckProtocolResultStatus(res))
                    return std::make_pair(std::unique_ptr< QueryResult >(), true);
                return std::make_pair(std::move(res), false);
        }

        std::unique_ptr< NativeQueryResult > lastres;
        bool goterror = false;

        // Read results until the PQgetResult returns nullptr, return the last one
        while (true)
        {
                if (!WaitForResult())
                    return std::make_pair(std::unique_ptr< NativeQueryResult >(), true);

                PGPtr< PGresult > res(PQgetResult(conn));
                if (!res)
                    break;

                if (goterror)
                    continue;

                std::unique_ptr< NativeQueryResult > queryresult(new NativeQueryResult(std::move(res)));

                if (!CheckResultStatus(queryresult))
                {
                        goterror = true;
                        lastres.reset();
                }
                else
                    lastres = std::move(queryresult);
        }

        return std::make_pair(std::move(lastres), goterror);
}


void PGSQLNativeTransactionDriver::NoticeReceiverCallback(void *arg, PGresult const *res)
{
        CNativeQueryResult queryresult(res);
        static_cast< PGSQLNativeTransactionDriver * >(arg)->HandleMessage(queryresult);
}

CNativeQueryResult::~CNativeQueryResult()
{
}

int CNativeQueryResult::GetResultStatus() const
{
        return PQresultStatus(cresult);
}

std::vector< QueryResultField > CNativeQueryResult::GetResultFields() const
{
        std::vector< QueryResultField > fields;
        int fieldcount = PQnfields(cresult);
        fields.reserve(fieldcount);
        for (int i = 0; i < fieldcount; ++i)
        {
                QueryResultField field;
                field.name = PQfname(cresult, i);
                field.formatcode = PQfformat(cresult, i);
                field.typemodifier = PQfmod(cresult, i);
                field.typeoid = static_cast< OID >(PQftype(cresult, i));
                fields.push_back(std::move(field));
        }
        return fields;

}

std::string CNativeQueryResult::GetErrorField(PG_DIAG_CODE fieldcode) const
{
        const char *fielddata = PQresultErrorField(cresult, static_cast<char>(fieldcode));
        return fielddata ? std::string(fielddata) : std::string();
}

uint32_t CNativeQueryResult::GetRowCount() const
{
        return PQntuples(cresult);
}

QueryResultValue CNativeQueryResult::GetValue(uint32_t rowid, uint32_t colid)
{
        int len = PQgetlength(cresult, rowid, colid);
        char const *data = PQgetvalue(cresult, rowid, colid);
        bool isnull = PQgetisnull(cresult, rowid, colid);

        if (isnull)
            return QueryResultValue{ .data = nullptr, .length = 0, .isnull = true };

        return QueryResultValue{ .data = data, .length = len, .isnull = false };
}

std::string CNativeQueryResult::GetErrorMessage() const
{
        return PQresultErrorMessage(cresult);
}

std::string CNativeQueryResult::GetVerboseErrorMessage() const
{
        std::string retval;
        char *verbosemessage = PQresultVerboseErrorMessage(cresult, PQERRORS_VERBOSE, PQSHOW_CONTEXT_ALWAYS);
        retval = std::string(verbosemessage);
        PQfreemem(verbosemessage);
        return retval;
}

bool CNativeQueryResult::HasError() const
{
        auto result = GetResultStatus();
        return result == PGRES_FATAL_ERROR || result == PGRES_NONFATAL_ERROR;
}

std::string CNativeQueryResult::GetCmd()
{
        return {};
}

unsigned CNativeQueryResult::GetCmdTuples()
{
        return 0;
}

NativeQueryResult::~NativeQueryResult()
{
}

std::string NativeQueryResult::GetCmd()
{
        return PQcmdStatus(result.get());
}

unsigned NativeQueryResult::GetCmdTuples()
{
        const char *tuples = PQcmdTuples(result.get());
        return Blex::DecodeUnsignedNumber<unsigned, const char *>(tuples, tuples + strnlen(tuples, 20), 10).first;
}

inline void HSVM_SetIntegerCell(HSVM *hsvm, HSVM_VariableId id_set, HSVM_ColumnId colid, int value)
{
        HSVM_VariableId var = HSVM_RecordCreate(hsvm, id_set, colid);
        HSVM_IntegerSet(hsvm, var, value);
}

void PGSQL_Connect(HSVM *hsvm, HSVM_VariableId id_set)
{
        HSVM_ColumnId col_name = HSVM_GetColumnId(hsvm, "NAME");
        HSVM_ColumnId col_value = HSVM_GetColumnId(hsvm, "VALUE");

        std::vector< std::string > strings;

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

                strings.push_back(name);
                strings.push_back(value);
        }

        if (len == 0)
        {
                HSVM_ThrowException(hsvm, "No parameters specified");
                return;
        }

        std::vector< const char * > params;
        std::vector< const char * > values;

        for (unsigned idx = 0; idx < strings.size() / 2; ++idx)
        {
                params.push_back(strings[idx * 2].c_str());
                values.push_back(strings[idx * 2 + 1].c_str());
        }

        params.push_back(nullptr);
        values.push_back(nullptr);

        PGconn *conn = PQconnectdbParams(params.data(), values.data(), true);

        if (PQstatus(conn) != CONNECTION_OK)
        {
                PGPtr< PGconn > connptr(conn);

                std::string errormessage = PQerrorMessage(conn);
                PQ_PRINT("Connection failed: " << errormessage);

                HSVM_ThrowException(hsvm, ("Connection failed: " + errormessage).c_str());
                return;
        }

        auto options = PGSQLNativeTransactionDriver::Options(); // value-initialize the options
        options.blobfolder = blobfolder;
        options.logstacktraces = logstacktraces;

        std::unique_ptr< PGSQLNativeTransactionDriver > driver(new PGSQLNativeTransactionDriver(hsvm, conn, options));
        int pid = driver->GetBackendPid();
        int32_t trans_id = GetVirtualMachine(hsvm)->GetSQLSupport().RegisterTransaction(std::move(driver));

        dynamic_cast< PGSQLNativeTransactionDriver *>(GetVirtualMachine(hsvm)->GetSQLSupport().GetTransaction(trans_id))->ScanTypes();

        HSVM_SetDefault(hsvm, id_set, HSVM_VAR_Record);
        HSVM_IntegerSet(hsvm, HSVM_RecordCreate(hsvm, id_set, HSVM_GetColumnId(hsvm, "ID")), trans_id);
        HSVM_IntegerSet(hsvm, HSVM_RecordCreate(hsvm, id_set, HSVM_GetColumnId(hsvm, "PID")), pid);
}

} // End of namespace PGSQL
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
