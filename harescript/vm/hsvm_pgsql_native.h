#ifndef blex_webhare_harescriptvm_hsvm_pgsqlprovider
#define blex_webhare_harescriptvm_hsvm_pgsqlprovider
//---------------------------------------------------------------------------

#include "hsvm_pgsql_base.h"

#include <libpq-fe.h>
#include <optional>
#include <string_view>

namespace HareScript
{
namespace SQLLib
{
namespace PGSQL
{

struct PGPtrDeleter
{
        inline void operator()(PGconn *conn) { PQfinish(conn); }
        inline void operator()(PGresult *result) { PQclear(result); }
        inline void operator()(PGcancel *cancel) { PQfreeCancel(cancel); }
};

template < class T > using PGPtr = std::unique_ptr< T, PGPtrDeleter >;

class CNativeQueryResult: public QueryResult {
    private:
        PGresult const *cresult;
    public:
        CNativeQueryResult(PGresult const *_cresult)
        : cresult(_cresult)
        {
        }

        virtual ~CNativeQueryResult();

        int GetResultStatus() const;

        virtual std::vector< QueryResultField > GetResultFields() const;
        virtual std::string GetErrorField(PG_DIAG_CODE fieldcode) const;
        virtual uint32_t GetRowCount() const;
        virtual QueryResultValue GetValue(uint32_t rowid, uint32_t colid);
        virtual std::string GetErrorMessage() const;
        virtual std::string GetVerboseErrorMessage() const;
        virtual bool HasError() const;
        virtual std::string GetCmd();
        virtual unsigned GetCmdTuples();

};

class NativeQueryResult: public CNativeQueryResult {
    private:
        PGPtr< PGresult > result;
    public:
        NativeQueryResult(PGPtr< PGresult > &&_result)
        : CNativeQueryResult(_result.get()), result(std::move(_result))
        {
        }

        virtual ~NativeQueryResult();

        virtual std::string GetCmd();
        virtual unsigned GetCmdTuples();
};

/** PostgreSQL transaction object */
class PGSQLNativeTransactionDriver : public PGSQLTransactionDriverBase
{
    public:

    private:
        struct PreparedStatement
        {
                PreparedStatement() : use(0) {}
                PreparedStatement(PreparedStatement const &rhs) = default;
                PreparedStatement(PreparedStatement &&rhs) = default;

                unsigned use;
                std::string name;
                std::string querystr;
        };

        /// PostgreSQL database connection
        PGconn *conn;

        /// Cancellation structure
        PGPtr< PGcancel > cancel;

        /// List of prepared statements
        std::map< std::string, PreparedStatement > prepared_statements;

        /// Counter for name generation
        uint64_t prepared_statements_counter;

        /** State of the PostgreSQL frontend protocol messages sent by a JavaScript connection sharing this
            transaction (see RunFrontendMessages). Kept between batches because a Parse and Describe can be followed by
            a Flush, and the Bind and Execute for that statement only arrive in the next batch.
        */
        struct SharedProtocolState
        {
                /// Parse message that hasn't been sent to the server yet
                bool have_parse = false;
                std::string parse_sql;
                std::vector< Oid > parse_oids;

                /// Whether the unnamed statement has been prepared on the server (after a Describe of the statement)
                bool have_prepared = false;

                /// Bind message waiting for its Execute
                bool have_bind = false;
                std::vector< std::optional< std::string > > bind_values;
                std::vector< int > bind_formats;
                int result_format = 1;

                /// Whether a Describe of the portal was requested
                bool describe_portal = false;

                /// Skip messages until the next Sync after an error, like the server does
                bool skip_until_sync = false;
        };
        SharedProtocolState sharedprotocol;

        /// Whether the work of our HareScript caller was open when the current call sharing this transaction started
        bool sharedcall_startedinwork = false;

        static void NoticeReceiverCallback(void *arg, PGresult const *res);
        std::unique_ptr< QueryResult > ExecQuery(Query &query, bool asyncresult);
        /** Wait for and read all results of the command sent last, without converting errors into HareScript
            exceptions
            @return False if the wait was aborted (the VM must abort or a HareScript exception has been thrown) */
        bool CollectResults(std::vector< PGPtr< PGresult > > *results);
        bool RunSharedExecute(std::string *out);
        bool RunSharedDescribeStatement(std::string *out);
        /** Check that the JavaScript side didn't begin or end the work of its HareScript caller. Rolls back a
            transaction it opened
            @return False if a HareScript exception has been thrown or the VM must abort */
        bool CheckSharedWorkState();
        bool CheckResultStatus(std::unique_ptr< NativeQueryResult > const &res);
        bool WaitForResult();
        /** Cancel the running command and discard its results, so the connection can be used for the next command
            @return True if the connection is idle again, false if the cancel request failed, the connection broke, the
                results couldn't be read within 10 seconds or the VM must abort */
        bool CancelAndDiscardResults();
        std::pair< std::unique_ptr< QueryResult >, bool > GetLastResult();

    public:
        /// Initializes PG transaction
        PGSQLNativeTransactionDriver(HSVM *vm, PGconn *conn, Options const &options);
        ~PGSQLNativeTransactionDriver();


        int GetBackendPid();

        /** Run PostgreSQL extended query protocol messages (Parse, Bind, Describe, Execute, Sync, Flush) for a
            JavaScript connection that shares this transaction, and return the responses the server would have sent.
            Only the unnamed statement and portal are supported. Throws if the messages begin or end the transaction.
            @param in Frontend messages
            @param newcall Whether these are the first messages of a new call sharing the transaction
            @param out Backend messages are appended here
            @return False if a HareScript exception has been thrown or the VM must abort */
        bool RunFrontendMessages(std::string const &in, bool newcall, std::string *out);

        bool IsWorkOpen();
        void SetWorkOpen(bool open);

        bool isworkopen;
};


} // End of namespace PGSQL
} // End of namespace SQLLib
} // End of namespace HareScript

//---------------------------------------------------------------------------
#endif // blex_webhare_harescriptvm_hsvm_pgsqlprovider
