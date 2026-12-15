#ifndef blex_webhare_harescriptvm_hsvm_pgsqlprotocol
#define blex_webhare_harescriptvm_hsvm_pgsqlprotocol
//---------------------------------------------------------------------------

#include "hsvm_pgsql_base.h"

/* PostgreSQL frontend/backend protocol support, for drivers that don't use libpq but send the extended query protocol
   messages to someone else to run them (the WASM driver, and the native driver in remote mode)
*/

namespace HareScript
{
namespace SQLLib
{
namespace PGSQL
{

#define PqMsg_Bind 'B'
#define PqMsg_Close 'C'
#define PqMsg_Describe 'D'
#define PqMsg_Execute 'E'
#define PqMsg_FunctionCall 'F'
#define PqMsg_Flush 'H'
#define PqMsg_Parse 'P'
#define PqMsg_Query 'Q'
#define PqMsg_Sync 'S'
#define PqMsg_Terminate 'X'
#define PqMsg_CopyFail 'f'
#define PqMsg_GSSResponse 'p'
#define PqMsg_PasswordMessage 'p'
#define PqMsg_SASLInitialResponse 'p'
#define PqMsg_SASLResponse 'p'

#define PqMsg_ParseComplete '1'
#define PqMsg_BindComplete '2'
#define PqMsg_CloseComplete '3'
#define PqMsg_NotificationResponse 'A'
#define PqMsg_CommandComplete 'C'
#define PqMsg_DataRow 'D'
#define PqMsg_ErrorResponse 'E'
#define PqMsg_CopyInResponse 'G'
#define PqMsg_CopyOutResponse 'H'
#define PqMsg_EmptyQueryResponse 'I'
#define PqMsg_BackendKeyData 'K'
#define PqMsg_NoticeResponse 'N'
#define PqMsg_AuthenticationRequest 'R'
#define PqMsg_ParameterStatus 'S'
#define PqMsg_RowDescription 'T'
#define PqMsg_FunctionCallResponse 'V'
#define PqMsg_CopyBothResponse 'W'
#define PqMsg_ReadyForQuery 'Z'
#define PqMsg_NoData 'n'
#define PqMsg_PortalSuspended 's'
#define PqMsg_ParameterDescription 't'
#define PqMsg_NegotiateProtocolVersion 'v'


/* These are the codes sent by both the frontend and backend. */

#define PqMsg_CopyDone				'c'
#define PqMsg_CopyData				'd'

struct QueryDataRow {
        uint32_t offset;
        uint32_t length;
};

struct QueryResultErrorField {
        char code;
        std::string value;
};

class ProtocolQueryResult: public QueryResult {
        char *data;
        unsigned length;

        uint32_t cachedrowidx = std::numeric_limits< uint32_t >::max();
        Blex::PodVector< QueryResultValue > cachedrowvalues;

        Blex::PodVector< QueryDataRow > rows;
        bool have_error;
        std::vector< QueryResultErrorField > errorfields;

        void ParseBuffer();
        void EnsureRowCached(uint32_t rowid);

        std::string cmdline;

    public:
        std::vector< QueryResultField > fields;

        /** Called with all result buffers concatenated. Buffer was malloc'ed and will be freed by destructor */
        ProtocolQueryResult(char *data, unsigned length);
        ~ProtocolQueryResult();

        virtual std::vector< QueryResultField > GetResultFields() const;
        virtual std::string GetErrorField(PG_DIAG_CODE fieldcode) const;
        uint32_t GetRowCount() const { return rows.size(); }
        bool HasError() const { return have_error; }
        QueryResultValue GetValue(uint32_t rowid, uint32_t colid);
        virtual std::string GetErrorMessage() const;
        virtual std::string GetVerboseErrorMessage() const;
        virtual std::string GetCmd();
        virtual unsigned GetCmdTuples();
};


/** Build the extended query protocol messages (Parse, Bind, Describe, Execute, Sync) to run a query
    @param query Query to run (its parameters must be finalized)
    @param querystr Query string (may differ from query.querystr, eg if a log prefix was added)
    @param prep_name Name of the prepared statement to use, empty to use the unnamed statement
    @param must_parse Whether to send a Parse message (needed for the unnamed statement, or to prepare a named one)
    @return Size of the messages, stored in query.fullquerybuf
*/
unsigned BuildExtendedQueryMessages(Query &query, std::string const &querystr, std::string const &prep_name, bool must_parse);

} // End of namespace PGSQL
} // End of namespace SQLLib
} // End of namespace HareScript

//---------------------------------------------------------------------------
#endif
