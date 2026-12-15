//---------------------------------------------------------------------------
#include <harescript/vm/allincludes.h>

//---------------------------------------------------------------------------

#include "hsvm_pgsql_protocol.h"
#include <harescript/vm/hsvm_context.h>
#include <harescript/vm/errors.h>
#include <blex/unicode.h>

#ifdef SHOW_PGSQL
 #define PQ_PRINT(x) DEBUGPRINT("PSQL: " << x)
#else
 #define PQ_PRINT(x) BLEX_NOOP_STATEMENT
#endif

namespace HareScript
{
namespace SQLLib
{
namespace PGSQL
{

ProtocolQueryResult::ProtocolQueryResult(char *data_, unsigned length_)
: data(data_)
, length(length_)
, have_error(false) {
        this->ParseBuffer();
}

ProtocolQueryResult::~ProtocolQueryResult() {
        free(data);
}

std::vector< QueryResultField > ProtocolQueryResult::GetResultFields() const {
        return fields;
}

std::string ProtocolQueryResult::GetErrorField(PG_DIAG_CODE fieldcode) const {
        for (auto const &field: errorfields)
            if (field.code == static_cast<char>(fieldcode))
                return field.value;
        return std::string();
}


void ProtocolQueryResult::ParseBuffer() {
        unsigned idx = 0;

        while (idx + 5 < length) {
                auto code = data[idx++];
                uint32_t len = Blex::getu32msb(&data[idx]);
                unsigned packetend = idx + len;
                idx += 4;
                if (packetend > length)
                    throw std::runtime_error("Invalid result buffer");
                switch (code) {
                        case PqMsg_RowDescription: { // Row description
                                if (len < 2)
                                        throw std::runtime_error("Invalid row description message");
                                unsigned colcount = Blex::getu16msb(&data[idx]);
                                idx += 2;
                                for (unsigned i = 0; i < colcount; ++i) {
                                        // field name (null-terminated string)
                                        auto itr = std::find(data + idx, data + packetend, 0);
                                        if (itr == data + packetend)
                                            throw std::runtime_error("Invalid row description message");
                                        std::string_view fieldname(data + idx, itr - (data + idx));
                                        idx += fieldname.size() + 1;
                                        if (idx + 18 > packetend)
                                            throw std::runtime_error("Invalid row description message");
                                        //uint32_t tableoid = Blex::getu32msb(&data[idx]); // unused
                                        idx += 4;
                                        //uint16_t attrnum = Blex::getu16msb(&data[idx]); // unused
                                        idx += 2;
                                        OID typeoid = static_cast<OID>(Blex::getu32msb(&data[idx]));
                                        idx += 4;
                                        //int16_t datatypesize = Blex::gets16msb(&data[idx]);
                                        idx += 2;
                                        int32_t typemodifier = Blex::gets32msb(&data[idx]);
                                        idx += 4;
                                        int16_t formatcode = Blex::gets16msb(&data[idx]);
                                        idx += 2;

                                        // Store field information
                                        QueryResultField field{ .name = fieldname, .typeoid = typeoid, .typemodifier = typemodifier, .formatcode = formatcode };
                                        // Fill field details
                                        fields.push_back(field);
                                        cachedrowvalues.push_back(QueryResultValue{});
                                }
                        } break;
                        case PqMsg_DataRow: { // Data row
                                QueryDataRow row{ .offset = idx, .length = len };
                                rows.push_back(row);
                        } break;
                        case PqMsg_ErrorResponse: { // Error message
                                have_error = true;
                                while (idx < packetend) {
                                        char fieldcode = data[idx++];
                                        if (fieldcode == 0)
                                            break;
                                        auto itr = std::find(data + idx, data + packetend, 0);
                                        if (itr == data +packetend)
                                            throw std::runtime_error("Invalid error message");
                                        std::string fieldvalue(data + idx, itr - (data + idx));
                                        idx += fieldvalue.size() + 1;

                                        QueryResultErrorField errorfield{ .code = fieldcode, .value = fieldvalue };
                                        errorfields.push_back(errorfield);
                                }
                        } break;
                        case PqMsg_CommandComplete: { // Command complete
                                // Command tag is a null-terminated string
                                auto itr = std::find(data + idx, data + packetend, 0);
                                if (itr == data + packetend)
                                    throw std::runtime_error("Invalid command complete message");
                                cmdline = std::string(data + idx, itr - (data + idx));
                                idx += cmdline.size() + 1;
                        } break;
                        default:
                                // Skip unknown message types
                                break;
                }
                idx = packetend;
        }

        if (idx < length)
                throw std::runtime_error("Invalid result buffer: extra data at end");
}

void ProtocolQueryResult::EnsureRowCached(uint32_t rowid) {
        if (cachedrowidx != rowid) {
                cachedrowidx = rowid;

                auto const &rowdata = rows[rowid];

                // Parse DataRow packet
                unsigned idx = rowdata.offset;
                if (rowdata.length < 2)
                    throw std::runtime_error("Invalid data row message");
                unsigned colcount = Blex::getu16msb(&data[idx]);
                idx += 2;
                if (colcount != fields.size())
                    throw std::runtime_error("Column count mismatch in data row message");
                for (unsigned colidx = 0; colidx < colcount; colidx++) {
                        if (idx + 4 > length)
                            throw std::runtime_error("Invalid data row message");
                        int32_t datalen = Blex::gets32msb(&data[idx]);
                        idx += 4;
                        if (datalen == -1) {
                                // NULL value
                                cachedrowvalues[colidx] = QueryResultValue{ .data = nullptr, .length = 0, .isnull = true };
                        } else {
                                if (idx + datalen > length)
                                    throw std::runtime_error("Invalid data row message");
                                char *dataptr = &data[idx];
                                idx += datalen;
                                cachedrowvalues[colidx] = QueryResultValue{ .data = dataptr, .length = datalen, .isnull = false };
                        }
                }
        }
}

QueryResultValue ProtocolQueryResult::GetValue(uint32_t rowid, uint32_t colid)
{
        EnsureRowCached(rowid);
        return cachedrowvalues[colid];
}

std::string ProtocolQueryResult::GetErrorMessage() const
{
        // FIXME: see which fields are actually returned by fe-protocol3.c:pqBuildErrorMessage3
        std::string message;
        auto severity = GetErrorField(PG_DIAG_CODE::SEVERITY_NONLOCALIZED);
        if (!severity.empty())
                message += severity + ":  ";
        auto sqlstate = GetErrorField(PG_DIAG_CODE::SQLSTATE);
        if (!sqlstate.empty())
                message += sqlstate + ": ";
        message += GetErrorField(PG_DIAG_CODE::MESSAGE_PRIMARY);
        message += "\n";
        auto detail = GetErrorField(PG_DIAG_CODE::MESSAGE_DETAIL);
        if (!detail.empty())
                message += "DETAIL: " + detail + "\n";
        auto hint = GetErrorField(PG_DIAG_CODE::MESSAGE_HINT);
        if (!hint.empty())
                message += "HINT: " + hint + "\n";
        auto context = GetErrorField(PG_DIAG_CODE::CONTEXT);
        if (!context.empty())
                message += "CONTEXT: " + context + "\n";

        return message;
}

std::string ProtocolQueryResult::GetCmd()
{
        return { cmdline.begin(), std::find(cmdline.begin(), cmdline.end(), ' ') };
}

unsigned ProtocolQueryResult::GetCmdTuples()
{
        auto ptr = cmdline.c_str();
        if (Blex::StrStartsWith(cmdline, "INSERT "))
            ptr += 7;
        else if (!Blex::CStrCompare(ptr, "SELECT ", 7) &&
            !Blex::CStrCompare(ptr, "DELETE ", 7) &&
            !Blex::CStrCompare(ptr, "UPDATE ", 7) &&
            !Blex::CStrCompare(ptr, "FETCH ", 6) &&
                !Blex::CStrCompare(ptr, "MERGE ", 6) &&
                !Blex::CStrCompare(ptr, "MOVE ", 5) &&
                !Blex::CStrCompare(ptr, "COPY ", 5))
            return 0;

        // Skip command verb (or INSERT OID)
        while (*ptr && *ptr != ' ')
            ++ptr;
        if (!*ptr)
            return 0;
        ++ptr;

        return Blex::DecodeUnsignedNumber<unsigned, const char *>(ptr, cmdline.c_str() + cmdline.size(), 10).first;
}

std::string ProtocolQueryResult::GetVerboseErrorMessage() const
{
        // FIXME: replicate libpq building the verbose error message from postgresql fe-protocol3.c:pqBuildErrorMessage3
        return GetErrorMessage();
}

unsigned BuildExtendedQueryMessages(Query &query, std::string const &querystr, std::string const &prep_name, bool must_parse)
{
        PQ_PRINT("build query");

        unsigned parsesize = must_parse ? 9 + prep_name.size() + querystr.size() + 4 * query.params.types.size() : 0;
        unsigned bindsize = 15 + prep_name.size() + 2 * query.params.formats.size() + 4 * query.params.types.size();
        for (auto len: query.params.lengths)
                bindsize += len;

        unsigned buffersize = 22 + parsesize + bindsize; // 7 for describe, 10 for execute message, 5 for sync

        Blex::PodVector< char > &fullquerybuf = query.fullquerybuf;
        fullquerybuf.resize(buffersize);
        unsigned idx = 0;

        // Parse
        if (must_parse)
        {
                fullquerybuf[idx++] = PqMsg_Parse;
                Blex::putu32msb(&fullquerybuf[idx], parsesize - 1);
                idx += 4;
                for (auto itr: prep_name) // statement
                    fullquerybuf[idx++] = itr;
                fullquerybuf[idx++] = 0;
                for (auto itr: querystr)
                    fullquerybuf[idx++] = itr;
                fullquerybuf[idx++] = 0; // end of query string
                Blex::putu16msb(&fullquerybuf[idx], query.params.types.size());
                idx += 2;
                for (auto itr: query.params.types) {
                        Blex::putu32msb(&fullquerybuf[idx], itr);
                        idx += 4;
                }
        }

        // Bind
        fullquerybuf[idx++] = PqMsg_Bind;
        Blex::putu32msb(&fullquerybuf[idx], bindsize - 1);
        idx += 4;
        fullquerybuf[idx++] = 0; // unnamed portal
        for (auto itr: prep_name) // statement
            fullquerybuf[idx++] = itr;
        fullquerybuf[idx++] = 0;
        Blex::putu16msb(&fullquerybuf[idx], query.params.formats.size());
        idx += 2;
        for (auto itr: query.params.formats) {
                Blex::putu16msb(&fullquerybuf[idx], itr); // parameter binary format
                idx += 2;
        }
        Blex::putu16msb(&fullquerybuf[idx], query.params.lengths.size());
        idx += 2;
        for (unsigned pidx = 0, e = query.params.lengths.size(); pidx < e; ++pidx) {
                unsigned len = query.params.lengths[pidx];
                Blex::putu32msb(&fullquerybuf[idx], len);
                idx += 4;
                std::copy(query.params.dataptrs[pidx], query.params.dataptrs[pidx] + len, &fullquerybuf[idx]);
                idx += len;
        }
        // result formats
        Blex::putu16msb(&fullquerybuf[idx], 1);
        idx += 2;
        Blex::putu16msb(&fullquerybuf[idx], query.astext ? 0 : 1);
        idx += 2;

        // describe
        fullquerybuf[idx++] = PqMsg_Describe;
        Blex::putu32msb(&fullquerybuf[idx], 6);
        idx += 4;
        fullquerybuf[idx++] = 'P'; // portal
        fullquerybuf[idx++] = 0; // unnamed portal

        // execute
        fullquerybuf[idx++] = PqMsg_Execute;
        Blex::putu32msb(&fullquerybuf[idx], 9);
        idx += 4;
        fullquerybuf[idx++] = 0; // unnamed portal
        Blex::putu32msb(&fullquerybuf[idx], 0); // max rows
        idx += 4;

        // sync
        fullquerybuf[idx++] = PqMsg_Sync;
        Blex::putu32msb(&fullquerybuf[idx], 4);
        idx += 4;

        if (idx != buffersize)
            throw std::runtime_error("Internal error: query buffer size mismatch");

        return idx;
}

bool PGSQLTransactionDriverBase::CheckProtocolResultStatus(std::unique_ptr< QueryResult > const &res)
{
        if (!res)
        {
                HSVM_ThrowException(*vm, "Unknown fatal error returned");
                return false;
        }

        if (res->HasError()) {
                auto severity = res->GetErrorField(PG_DIAG_CODE::SEVERITY_NONLOCALIZED);
                auto message = res->GetErrorField(PG_DIAG_CODE::MESSAGE_PRIMARY);
                if (severity == "FATAL" || severity == "PANIC") {
                        PQ_PRINT("Got fatal error: " << message);
                        if (HandleMessage(*res) && !vm->is_unwinding)
                            HSVM_ThrowException(*vm, ("Fatal error returned: " + message).c_str());
                        return !vm->is_unwinding;
                } else {
                        PQ_PRINT("Got non-fatal error: " << message);
                        if (HandleMessage(*res) && !vm->is_unwinding)
                            HSVM_ThrowException(*vm, ("Non-fatal error returned: " + message).c_str());
                        return !vm->is_unwinding;
                }
        }

        return true;
}

} // End of namespace PGSQL
} // End of namespace SQLLib
} // End of namespace HareScript
