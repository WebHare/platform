#pragma GCC diagnostic ignored "-Wuninitialized"

//---------------------------------------------------------------------------
#include <harescript/vm/allincludes.h>

//---------------------------------------------------------------------------

#include "hsvm_pgsql_native.h"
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

std::unique_ptr< QueryResult > PGSQLNativeTransactionDriver::ExecQuery(Query &query, bool asyncresult)
{
        query.params.Finalize();

        // Our queries replace the unnamed statement a shared connection may have prepared
        sharedprotocol.have_prepared = false;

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
        if (prep.use < 16 && (query.querystr.compare(0, 7, "SELECT "sv) == 0 || query.querystr.compare(0, 7, "INSERT "sv) == 0) && logprefix.empty())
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


namespace
{

/// Reads the fields of a PostgreSQL protocol message
class ProtocolMessageReader
{
    private:
        std::string_view data;
        bool failed = false;

    public:
        ProtocolMessageReader(std::string_view _data) : data(_data) {}

        bool Failed() const { return failed; }
        bool AtEnd() const { return data.empty(); }

        int32_t ReadInt32()
        {
                if (data.size() < 4)
                {
                        failed = true;
                        return 0;
                }
                int32_t retval = Blex::getu32msb(data.data());
                data.remove_prefix(4);
                return retval;
        }
        uint16_t ReadUInt16()
        {
                if (data.size() < 2)
                {
                        failed = true;
                        return 0;
                }
                uint16_t retval = Blex::getu16msb(data.data());
                data.remove_prefix(2);
                return retval;
        }
        int16_t ReadInt16()
        {
                if (data.size() < 2)
                {
                        failed = true;
                        return 0;
                }
                int16_t retval = Blex::getu16msb(data.data());
                data.remove_prefix(2);
                return retval;
        }
        char ReadByte()
        {
                if (data.empty())
                {
                        failed = true;
                        return 0;
                }
                char retval = data[0];
                data.remove_prefix(1);
                return retval;
        }
        std::string_view ReadCString()
        {
                auto pos = data.find('\0');
                if (pos == std::string_view::npos)
                {
                        failed = true;
                        return {};
                }
                std::string_view retval = data.substr(0, pos);
                data.remove_prefix(pos + 1);
                return retval;
        }
        std::string_view ReadBytes(size_t len)
        {
                if (data.size() < len)
                {
                        failed = true;
                        return {};
                }
                std::string_view retval = data.substr(0, len);
                data.remove_prefix(len);
                return retval;
        }
};

/// Writes PostgreSQL backend protocol messages
class ProtocolMessageWriter
{
    private:
        std::string &out;
        size_t start;

    public:
        ProtocolMessageWriter(std::string *_out, char code)
        : out(*_out)
        {
                out.push_back(code);
                start = out.size();
                out.append(4, '\0');
        }
        ~ProtocolMessageWriter()
        {
                Blex::putu32msb(&out[start], out.size() - start);
        }

        void WriteInt32(int32_t value)
        {
                char buf[4];
                Blex::putu32msb(buf, value);
                out.append(buf, 4);
        }
        void WriteInt16(int16_t value)
        {
                char buf[2];
                Blex::putu16msb(buf, value);
                out.append(buf, 2);
        }
        void WriteByte(char value)
        {
                out.push_back(value);
        }
        void WriteCString(std::string_view value)
        {
                out.append(value);
                out.push_back('\0');
        }
        void WriteBytes(char const *data, size_t len)
        {
                out.append(data, len);
        }
};

void WriteErrorResponse(std::string *out, PGresult const *res)
{
        static const char fieldcodes[] = { 'S', 'V', 'C', 'M', 'D', 'H', 'P', 'p', 'q', 'W', 's', 't', 'c', 'd', 'n', 'F', 'L', 'R' };

        ProtocolMessageWriter msg(out, 'E');
        for (char code: fieldcodes)
        {
                char const *value = PQresultErrorField(res, code);
                if (value)
                {
                        msg.WriteByte(code);
                        msg.WriteCString(value);
                }
        }
        msg.WriteByte('\0');
}

void WriteErrorResponse(std::string *out, std::string_view severity, std::string_view sqlstate, std::string_view message)
{
        ProtocolMessageWriter msg(out, 'E');
        msg.WriteByte('S');
        msg.WriteCString(severity);
        msg.WriteByte('V');
        msg.WriteCString(severity);
        msg.WriteByte('C');
        msg.WriteCString(sqlstate);
        msg.WriteByte('M');
        msg.WriteCString(message);
        msg.WriteByte('\0');
}

/// Writes a RowDescription or NoData message describing the result columns of a result or described statement
void WriteRowDescription(std::string *out, PGresult const *res, bool returnstuples)
{
        int nfields = PQnfields(res);
        if (!returnstuples && nfields == 0)
        {
                ProtocolMessageWriter msg(out, 'n');
                return;
        }

        ProtocolMessageWriter msg(out, 'T');
        msg.WriteInt16(nfields);
        for (int i = 0; i < nfields; ++i)
        {
                msg.WriteCString(PQfname(res, i));
                msg.WriteInt32(PQftable(res, i));
                msg.WriteInt16(PQftablecol(res, i));
                msg.WriteInt32(PQftype(res, i));
                msg.WriteInt16(PQfsize(res, i));
                msg.WriteInt32(PQfmod(res, i));
                msg.WriteInt16(PQfformat(res, i));
        }
}

} // End of anonymous namespace

bool PGSQLNativeTransactionDriver::CollectResults(std::vector< PGPtr< PGresult > > *results)
{
        while (true)
        {
                // WaitForResult can return as soon as some data arrived, keep waiting until a whole result is available
                // so PQgetResult won't block
                do
                {
                        if (!WaitForResult())
                            return false;
                } while (PQconsumeInput(conn) && PQisBusy(conn));

                PGPtr< PGresult > res(PQgetResult(conn));
                if (!res)
                    return true;

                results->push_back(std::move(res));
        }
}

bool PGSQLNativeTransactionDriver::RunSharedDescribeStatement(std::string *out)
{
        SharedProtocolState &state = sharedprotocol;
        if (!state.have_parse)
        {
                WriteErrorResponse(out, "ERROR", "26000", "Describe of a statement without a preceding Parse");
                state.skip_until_sync = true;
                return true;
        }

        state.have_parse = false;
        std::vector< PGPtr< PGresult > > results;
        if (!PQsendPrepare(conn, "", state.parse_sql.c_str(), state.parse_oids.size(), state.parse_oids.data()) || !CollectResults(&results))
            return false;

        for (auto &res: results)
            if (PQresultStatus(res.get()) != PGRES_COMMAND_OK)
            {
                    WriteErrorResponse(out, res.get());
                    state.skip_until_sync = true;
                    return true;
            }

        state.have_prepared = true;
        ProtocolMessageWriter(out, '1'); // ParseComplete

        results.clear();
        if (!PQsendDescribePrepared(conn, "") || !CollectResults(&results))
            return false;

        for (auto &res: results)
        {
                if (PQresultStatus(res.get()) != PGRES_COMMAND_OK)
                {
                        WriteErrorResponse(out, res.get());
                        state.skip_until_sync = true;
                        return true;
                }

                {
                        ProtocolMessageWriter msg(out, 't'); // ParameterDescription
                        int nparams = PQnparams(res.get());
                        msg.WriteInt16(nparams);
                        for (int i = 0; i < nparams; ++i)
                            msg.WriteInt32(PQparamtype(res.get(), i));
                }

                // A described statement has no tuples status, so only send NoData for statements without columns
                WriteRowDescription(out, res.get(), false);
        }
        return true;
}

bool PGSQLNativeTransactionDriver::RunSharedExecute(std::string *out)
{
        SharedProtocolState &state = sharedprotocol;
        if (!state.have_bind)
        {
                WriteErrorResponse(out, "ERROR", "34000", "Execute without a preceding Bind");
                state.skip_until_sync = true;
                return true;
        }
        if (!state.have_parse && !state.have_prepared)
        {
                WriteErrorResponse(out, "ERROR", "26000", "Bind without a preceding Parse");
                state.skip_until_sync = true;
                return true;
        }

        std::vector< char const * > values;
        std::vector< int > lengths;
        values.reserve(state.bind_values.size());
        lengths.reserve(state.bind_values.size());
        for (auto const &value: state.bind_values)
        {
                values.push_back(value ? value->data() : nullptr);
                lengths.push_back(value ? value->size() : 0);
        }

        bool sentparse = state.have_parse;
        int sendres;
        if (sentparse)
        {
                // Parameters without a type in the Parse message are unspecified, libpq wants a type for every parameter
                state.parse_oids.resize(values.size(), 0);

                PQ_PRINT("Execute shared query: " << state.parse_sql);
                sendres = PQsendQueryParams(
                    conn,
                    state.parse_sql.c_str(),
                    values.size(),
                    state.parse_oids.data(),
                    values.data(),
                    lengths.data(),
                    state.bind_formats.data(),
                    state.result_format);
        }
        else
        {
                PQ_PRINT("Execute shared prepared statement");
                sendres = PQsendQueryPrepared(
                    conn,
                    "",
                    values.size(),
                    values.data(),
                    lengths.data(),
                    state.bind_formats.data(),
                    state.result_format);
        }

        state.have_parse = false;
        state.have_bind = false;
        bool describe_portal = state.describe_portal;
        state.describe_portal = false;

        if (!sendres)
        {
                WriteErrorResponse(out, "FATAL", "08006", std::string("Could not send query: ") + PQerrorMessage(conn));
                state.skip_until_sync = true;
                return true;
        }

        std::vector< PGPtr< PGresult > > results;
        if (!CollectResults(&results))
            return false;

        /* libpq parses, binds and executes in one go, so we can't tell in which step an error occurred. We always send
           ParseComplete, so a parse error arrives after it instead of in its place. postgrease doesn't care.
        */
        if (sentparse)
            ProtocolMessageWriter(out, '1'); // ParseComplete

        bool sentbindcomplete = false;
        for (auto &res: results)
        {
                auto status = PQresultStatus(res.get());
                if (status == PGRES_COMMAND_OK || status == PGRES_TUPLES_OK)
                {
                        if (!sentbindcomplete)
                        {
                                ProtocolMessageWriter(out, '2'); // BindComplete
                                sentbindcomplete = true;
                        }
                        if (describe_portal)
                            WriteRowDescription(out, res.get(), status == PGRES_TUPLES_OK);

                        int nrows = PQntuples(res.get());
                        int nfields = PQnfields(res.get());
                        for (int row = 0; row < nrows; ++row)
                        {
                                ProtocolMessageWriter msg(out, 'D'); // DataRow
                                msg.WriteInt16(nfields);
                                for (int col = 0; col < nfields; ++col)
                                {
                                        if (PQgetisnull(res.get(), row, col))
                                        {
                                                msg.WriteInt32(-1);
                                                continue;
                                        }
                                        int len = PQgetlength(res.get(), row, col);
                                        msg.WriteInt32(len);
                                        msg.WriteBytes(PQgetvalue(res.get(), row, col), len);
                                }
                        }

                        ProtocolMessageWriter(out, 'C').WriteCString(PQcmdStatus(res.get())); // CommandComplete
                }
                else if (status == PGRES_EMPTY_QUERY)
                {
                        WriteErrorResponse(out, "ERROR", "42601", "Empty query string");
                        state.skip_until_sync = true;
                        return true;
                }
                else if (status == PGRES_COPY_IN || status == PGRES_COPY_OUT || status == PGRES_COPY_BOTH)
                {
                        // Can't happen without blocking the connection, as we haven't sent any COPY data
                        WriteErrorResponse(out, "FATAL", "0A000", "COPY is not supported in a shared transaction");
                        state.skip_until_sync = true;
                        return true;
                }
                else
                {
                        WriteErrorResponse(out, res.get());
                        state.skip_until_sync = true;
                        return true;
                }
        }

        if (PQstatus(conn) == CONNECTION_BAD)
        {
                WriteErrorResponse(out, "FATAL", "08006", "The connection to the database isn't healthy anymore");
                state.skip_until_sync = true;
        }
        return true;
}

bool PGSQLNativeTransactionDriver::CheckSharedWorkState()
{
        PGTransactionStatusType transstatus = PQtransactionStatus(conn);
        if (transstatus == PQTRANS_UNKNOWN) // Broken connection, that has already been reported
            return true;

        bool inwork = transstatus != PQTRANS_IDLE;
        if (inwork == sharedcall_startedinwork)
            return true;

        if (inwork)
        {
                // Roll back the transaction the JavaScript side opened, so our caller can continue
                std::vector< PGPtr< PGresult > > results;
                if (!PQsendQuery(conn, "ROLLBACK") || !CollectResults(&results))
                    return false;
        }
        HSVM_ThrowException(*vm, sharedcall_startedinwork
            ? "The JavaScript function ended the work of its caller"
            : "The JavaScript function opened work in the transaction of its caller");
        return false;
}

bool PGSQLNativeTransactionDriver::RunFrontendMessages(std::string const &in, bool newcall, std::string *out)
{
        SharedProtocolState &state = sharedprotocol;

        // A new call starts with a clean slate, even if the previous call didn't finish its last batch
        if (newcall)
            state = SharedProtocolState();

        // Read the results of HareScript queries still in flight, we can't send anything before that
        if (GetLastResult().second)
            return false;

        // The JavaScript side may not begin or end the work of its HareScript caller. Take the state once per call, a
        // batch may end with a Flush instead of a Sync, after its statements have been executed
        if (newcall)
            sharedcall_startedinwork = PQtransactionStatus(conn) != PQTRANS_IDLE;

        ProtocolMessageReader messages(in);
        while (!messages.AtEnd())
        {
                char code = messages.ReadByte();
                int32_t len = messages.ReadInt32();
                std::string_view body = messages.ReadBytes(len >= 4 ? len - 4 : 0);
                if (messages.Failed() || len < 4)
                {
                        HSVM_ThrowException(*vm, "Invalid PostgreSQL protocol message received from the shared connection");
                        return false;
                }

                if (code == 'S') // Sync
                {
                        // The unnamed statement stays prepared on the server until the next Parse
                        bool have_prepared = state.have_prepared;
                        state = SharedProtocolState();
                        state.have_prepared = have_prepared;

                        if (!CheckSharedWorkState())
                            return false;

                        PGTransactionStatusType transstatus = PQtransactionStatus(conn);
                        ProtocolMessageWriter msg(out, 'Z'); // ReadyForQuery
                        switch (transstatus)
                        {
                                case PQTRANS_INTRANS:   msg.WriteByte('T'); break;
                                case PQTRANS_INERROR:   msg.WriteByte('E'); break;
                                default:                msg.WriteByte('I'); break;
                        }
                        continue;
                }

                if (state.skip_until_sync)
                    continue;

                ProtocolMessageReader msg(body);
                switch (code)
                {
                        case 'P': // Parse
                        {
                                std::string_view name = msg.ReadCString();
                                std::string_view sql = msg.ReadCString();
                                unsigned noids = msg.ReadUInt16();
                                state.parse_oids.clear();
                                for (unsigned i = 0; i < noids; ++i)
                                    state.parse_oids.push_back(msg.ReadInt32());
                                if (msg.Failed())
                                    break;
                                if (!name.empty())
                                {
                                        WriteErrorResponse(out, "ERROR", "0A000", "Named statements are not supported in a shared transaction");
                                        state.skip_until_sync = true;
                                        continue;
                                }
                                state.parse_sql = sql;
                                state.have_parse = true;
                                state.have_prepared = false;
                        } break;

                        case 'B': // Bind
                        {
                                std::string_view portal = msg.ReadCString();
                                std::string_view statement = msg.ReadCString();
                                unsigned nformats = msg.ReadUInt16();
                                std::vector< int > formats;
                                for (unsigned i = 0; i < nformats; ++i)
                                    formats.push_back(msg.ReadInt16());
                                unsigned nvalues = msg.ReadUInt16();
                                state.bind_values.clear();
                                for (unsigned i = 0; i < nvalues; ++i)
                                {
                                        int32_t valuelen = msg.ReadInt32();
                                        if (valuelen < 0)
                                            state.bind_values.push_back(std::nullopt);
                                        else
                                            state.bind_values.push_back(std::string(msg.ReadBytes(valuelen)));
                                }
                                unsigned nresultformats = msg.ReadUInt16();
                                std::vector< int > resultformats;
                                for (unsigned i = 0; i < nresultformats; ++i)
                                    resultformats.push_back(msg.ReadInt16());
                                if (msg.Failed())
                                    break;
                                if (!portal.empty() || !statement.empty())
                                {
                                        WriteErrorResponse(out, "ERROR", "0A000", "Named statements and portals are not supported in a shared transaction");
                                        state.skip_until_sync = true;
                                        continue;
                                }
                                if (nformats != 0 && nformats != 1 && nformats != nvalues)
                                {
                                        WriteErrorResponse(out, "ERROR", "08P01", "Bind message has an invalid number of parameter formats");
                                        state.skip_until_sync = true;
                                        continue;
                                }
                                // libpq wants one format per parameter (or none for all-text)
                                state.bind_formats.assign(nvalues, nformats == 0 ? 0 : formats[0]);
                                if (nformats == nvalues)
                                    state.bind_formats = formats;

                                // libpq only supports one result format for all columns
                                state.result_format = nresultformats == 0 ? 0 : resultformats[0];
                                for (int format: resultformats)
                                    if (format != state.result_format)
                                    {
                                            WriteErrorResponse(out, "ERROR", "0A000", "Mixed result formats are not supported in a shared transaction");
                                            state.skip_until_sync = true;
                                            break;
                                    }
                                if (state.skip_until_sync)
                                    continue;

                                state.have_bind = true;
                        } break;

                        case 'D': // Describe
                        {
                                char type = msg.ReadByte();
                                std::string_view name = msg.ReadCString();
                                if (msg.Failed())
                                    break;
                                if (!name.empty())
                                {
                                        WriteErrorResponse(out, "ERROR", "0A000", "Named statements and portals are not supported in a shared transaction");
                                        state.skip_until_sync = true;
                                        continue;
                                }
                                if (type == 'P')
                                    state.describe_portal = true;
                                else if (type == 'S')
                                {
                                        if (!RunSharedDescribeStatement(out))
                                            return false;
                                }
                                else
                                {
                                        WriteErrorResponse(out, "ERROR", "08P01", "Invalid Describe message");
                                        state.skip_until_sync = true;
                                        continue;
                                }
                        } break;

                        case 'E': // Execute
                        {
                                std::string_view portal = msg.ReadCString();
                                int32_t maxrows = msg.ReadInt32();
                                if (msg.Failed())
                                    break;
                                if (!portal.empty() || maxrows != 0)
                                {
                                        WriteErrorResponse(out, "ERROR", "0A000", "Named portals and row limits are not supported in a shared transaction");
                                        state.skip_until_sync = true;
                                        continue;
                                }
                                if (!RunSharedExecute(out) || !CheckSharedWorkState())
                                    return false;
                        } break;

                        case 'H': // Flush - we always return all responses
                            break;

                        default:
                        {
                                WriteErrorResponse(out, "ERROR", "0A000", std::string("PostgreSQL protocol message '") + code + "' is not supported in a shared transaction");
                                state.skip_until_sync = true;
                                continue;
                        }
                }

                if (msg.Failed())
                {
                        HSVM_ThrowException(*vm, "Invalid PostgreSQL protocol message received from the shared connection");
                        return false;
                }
        }
        return true;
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

void PGSQL_RunSharedProtocol(HSVM *hsvm, HSVM_VariableId id_set)
{
        int32_t transid = HSVM_IntegerGet(hsvm, HSVM_Arg(0));
        auto driver = dynamic_cast< PGSQLNativeTransactionDriver *>(GetVirtualMachine(hsvm)->GetSQLSupport().GetTransaction(transid));
        if (!driver)
        {
                HSVM_ThrowException(hsvm, "The specified transaction is not a native PostgreSQL transaction");
                return;
        }

        // Copy the messages, running the queries can run HareScript code (eg. to handle notices)
        std::string in = HSVM_StringGetSTD(hsvm, HSVM_Arg(1));
        bool newcall = HSVM_BooleanGet(hsvm, HSVM_Arg(2));

        std::string out;
        if (!driver->RunFrontendMessages(in, newcall, &out))
            return;

        HSVM_StringSetSTD(hsvm, id_set, out);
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
        HSVM_RegisterFunction(regdata, "__PGSQL_RUNSHAREDPROTOCOL::S:ISB", PGSQL_RunSharedProtocol);

        return 1;
}

} //end extern "C"
