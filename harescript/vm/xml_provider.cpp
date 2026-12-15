//---------------------------------------------------------------------------
#include <harescript/vm/allincludes.h>

//---------------------------------------------------------------------------
#include "xml_provider.h"
#include <harescript/vm/hsvm_dllinterface_blex.h>

//#define TRACECREATION

#if defined(WHBUILD_DEBUG) && defined(TRACECREATION)
 #define TC_PRINT(x) DEBUGPRINT(x)
#else
 #define TC_PRINT(x) (void)0
#endif


namespace Blex { namespace XML {
xmlCharEncodingHandlerPtr GetxmlCopyCharEncodingHandler();
} } //end blex::xml

namespace HareScript
{
namespace Xml
{

xmlCharEncoding GetEncoding(std::string encoding)
{
        xmlCharEncoding enc = XML_CHAR_ENCODING_NONE;
        Blex::ToUppercase(encoding.begin(), encoding.end());

             if (encoding == "UTF-8")       enc = XML_CHAR_ENCODING_UTF8;
        else if (encoding == "UTF-16-LE")   enc = XML_CHAR_ENCODING_UTF16LE;
        else if (encoding == "UTF-16-BE")   enc = XML_CHAR_ENCODING_UTF16BE;
        else if (encoding == "UCS-4-LE")    enc = XML_CHAR_ENCODING_UCS4LE;
        else if (encoding == "UCS-4-BE")    enc = XML_CHAR_ENCODING_UCS4BE;
//        else if (encoding == "EBCDIC")      enc = XML_CHAR_ENCODING_EBCDIC;
        else if (encoding == "UCS-4-2143")  enc = XML_CHAR_ENCODING_UCS4_2143;
        else if (encoding == "UCS-4-3412")  enc = XML_CHAR_ENCODING_UCS4_3412;
        else if (encoding == "UCS-2")       enc = XML_CHAR_ENCODING_UCS2;
        else if (encoding == "ISO-8859-1"
              || encoding == "LATIN-1")     enc = XML_CHAR_ENCODING_8859_1;
        else if (encoding == "ISO-8859-2"
              || encoding == "LATIN-2")     enc = XML_CHAR_ENCODING_8859_2;
        else if (encoding == "ISO-8859-3")  enc = XML_CHAR_ENCODING_8859_3;
        else if (encoding == "ISO-8859-4")  enc = XML_CHAR_ENCODING_8859_4;
        else if (encoding == "ISO-8859-5")  enc = XML_CHAR_ENCODING_8859_5;
        else if (encoding == "ISO-8859-6")  enc = XML_CHAR_ENCODING_8859_6;
        else if (encoding == "ISO-8859-7")  enc = XML_CHAR_ENCODING_8859_7;
        else if (encoding == "ISO-8859-8")  enc = XML_CHAR_ENCODING_8859_8;
        else if (encoding == "ISO-8859-9")  enc = XML_CHAR_ENCODING_8859_9;
        else if (encoding == "ISO-2022-JP") enc = XML_CHAR_ENCODING_2022_JP;
        else if (encoding == "SHIFT-JIS")   enc = XML_CHAR_ENCODING_SHIFT_JIS;
        else if (encoding == "EUC-JP")      enc = XML_CHAR_ENCODING_EUC_JP;
        else if (encoding == "ASCII")       enc = XML_CHAR_ENCODING_ASCII;

        return enc;
}

// ADDME duplicate with Node::GetNodeName in libblex
std::string GetNodeName(xmlNodePtr node)
{
        std::string nodename;
        switch (node->type)
        {
                // node names as defined in
                // http://www.w3.org/TR/DOM-Level-2-Core/core.html#ID-1841493061
                case XML_TEXT_NODE:
                    nodename = "#text";
                    break;
                case XML_CDATA_SECTION_NODE:
                    nodename = "#cdata-section";
                    break;
                case XML_COMMENT_NODE:
                    nodename = "#comment";
                    break;
                case XML_DOCUMENT_NODE:
                    nodename = "#document";
                    break;
                case XML_DOCUMENT_FRAG_NODE:
                    nodename = "#document-fragment";
                    break;
                case XML_ATTRIBUTE_NODE:
                case XML_ELEMENT_NODE:
                    if (node->ns && node->ns->prefix && xmlStrlen(node->ns->prefix) > 0)
                    {
                            nodename.assign((char *)node->ns->prefix);
                            nodename += ":";
                    }
                    if (node->name)
                        nodename += (char *)node->name;
                    break;
                default:
                    if (node->name)
                        nodename.assign((char *)node->name);
                    break;
        }
        return nodename;
}

std::string GetNodeContent(xmlNodePtr node)
{
        xmlChar *content = NULL;
        bool should_free = false;
        switch (node->type)
        {
                case XML_ATTRIBUTE_NODE:
                    content = xmlNodeListGetString(node->doc, node->children, 1);
                    should_free = true;
                    break;
                case XML_TEXT_NODE:
                case XML_CDATA_SECTION_NODE:
                case XML_PI_NODE:
                case XML_COMMENT_NODE:
                    content = node->content;
                    break;
                default: ;
        }
        std::string nodevalue;
        if (content)
        {
                nodevalue.assign((char *)content);
                if (should_free)
                    xmlFree(content);
        }
        return nodevalue;
}

// -----------------------------------------------------------------------------
//
// XMLDocRef
//

XMLDocRef::XMLDocRef(XMLDocRef const &rhs)
: data(rhs.data)
{
        if (data)
            ++Data::LockedSecureData::WriteRef(data->sdata)->refcount;
}

XMLDocRef::XMLDocRef(xmlDocPtr _doc, bool _readonly)
{
        if (_doc)
            data = new Data(_doc, _readonly);
        else
            data = 0;
}

XMLDocRef::~XMLDocRef()
{
        if (data && --Data::LockedSecureData::WriteRef(data->sdata)->refcount == 0)
            delete data;
}

XMLDocRef::Data::Data(xmlDocPtr _doc, bool _readonly)
: readonly(_readonly)
, doc(_doc)
{
        TC_PRINT("xml new document " << doc);
}

XMLDocRef::Data::~Data()
{
        if (doc)
        {
                for (auto itr: unlinkedheads)
                    xmlFreeNode(itr);

                xmlFreeDoc(doc);
                TC_PRINT("xmlFreeDoc " << doc);
        }
}

XMLDocRef::Data::SecureData::~SecureData()
{
        if (schema)
            xmlSchemaFree(schema);
}

// -----------------------------------------------------------------------------
//
// XMLContextReadData
//

//Create a new XML parsing context
XMLContextReadData::XMLContextReadData()
{
        TC_PRINT("Create XMLContextReadData " << this);
//        readonly = false;

        from_html = false;

        // Add the default xml: namespace to the context (we're adding it here, so
        // it can be overridden by using AddXPathNamespace)
        xpath_namespaces["http://www.w3.org/XML/1998/namespace"] = "xml";
}

//Destruct a XML parsing context. Free all memory
XMLContextReadData::~XMLContextReadData()
{
        TC_PRINT("Destroying XMLContextReadData " << this);
}

xmlSchemaPtr XMLContextReadData::GetSchemaPtr()
{
        XMLDocRef::Data *data = doc.get();
        if (!data)
           return 0;

        XMLDocRef::Data::LockedSecureData::WriteRef lock(data->sdata);
        return lock->schema;
}

/// Routes libxml2 errors to an error catcher while in scope, and restores the previous error handler afterwards
class ScopedXMLErrorCatcher
{
    public:
        explicit ScopedXMLErrorCatcher(Blex::XML::ErrorCatcher *catcher)
        : prevhandler(xmlStructuredError)
        , prevcontext(xmlStructuredErrorContext)
        {
                xmlSetStructuredErrorFunc(catcher, HareScript::Xml::HandleXMLError);
        }
        ~ScopedXMLErrorCatcher()
        {
                xmlSetStructuredErrorFunc(prevcontext, prevhandler);
        }

    private:
        xmlStructuredErrorFunc prevhandler;
        void *prevcontext;
};

/** Read the complete contents of a blob into memory
    @return False if the blob was too big to parse (an exception has been thrown in that case) */
static bool ReadWholeBlob(HSVM *hsvm, HSVM_VariableId blob, std::string *data)
{
        long long int length = HSVM_BlobLength(hsvm, blob);
        if (length > std::numeric_limits< int >::max()) //sanity limit: the whole document is kept in memory next to the parsed tree, and HSVM_BlobRead takes an int
        {
                HSVM_ThrowException(hsvm, "Document is too big to parse");
                return false;
        }

        data->resize(length);
        int blobid = HSVM_BlobOpen(hsvm, blob);
        std::size_t pos = 0;
        while (pos < data->size())
        {
                int numread = HSVM_BlobRead(hsvm, blobid, data->size() - pos, &(*data)[pos]);
                if (numread <= 0)
                    break;
                pos += numread;
        }
        HSVM_BlobClose(hsvm, blobid);
        data->resize(pos);
        return true;
}

/** Feeds a document that's already in memory to libxml2 through a read callback, so libxml2 converts and discards the
    input in chunks.
    We don't use xml/htmlCreateMemoryParserCtxt: with a memory buffer, libxml2 converts the whole document at once when
    an encoding is set. With libxml2 2.11 that stopped parsing beyond 10MB ('Huge input lookup'). A standalone test with
    libxml2 2.11.9 and 2.13.9 didn't reproduce that limit, but the callback avoids converting everything up front. */
struct MemoryReader
{
        explicit MemoryReader(std::string const &_data) : data(_data), pos(0) {}

        static int Read(void *context, char *buffer, int len)
        {
                MemoryReader *reader = static_cast< MemoryReader * >(context);
                std::size_t toread = std::min< std::size_t >(len, reader->data.size() - reader->pos);
                std::copy(reader->data.data() + reader->pos, reader->data.data() + reader->pos + toread, buffer);
                reader->pos += toread;
                return toread;
        }

        std::string const &data;
        std::size_t pos;
};

bool XMLContextReadData::ParseHTMLBlob(HSVM *hsvm, HSVM_VariableId blob, HSVM_VariableId encoding, bool readonly, bool noimplied)
{
        std::string data;
        if (!ReadWholeBlob(hsvm, blob, &data))
            return false;

        xmlCharEncoding enc = GetEncoding(HSVM_StringGetSTD(hsvm, encoding));
        // A BOM forces UTF-8
        if (data.size() >= 3 && data[0] == (char)0xEF && data[1] == (char)0xBB && data[2] == (char)0xBF)
        {
                enc = XML_CHAR_ENCODING_UTF8;
                data.erase(0, 3);
        }
        if (data.empty()) //MakeXMLDocumentFromHTML deals with empty documents
            return false;

        ScopedXMLErrorCatcher catcher(&errorcatcher);

        // There is no htmlCreateIOParserCtxt, so set up the input like htmlCreateMemoryParserCtxt does
        MemoryReader reader(data);
        htmlParserCtxtPtr ctx = htmlNewParserCtxt();
        if (!ctx)
            return false;

        xmlParserInputBufferPtr inputbuffer = xmlParserInputBufferCreateIO(&MemoryReader::Read, NULL, &reader, XML_CHAR_ENCODING_NONE);
        xmlParserInputPtr input = inputbuffer ? xmlNewIOInputStream(ctx, inputbuffer, XML_CHAR_ENCODING_NONE) : NULL;
        if (!input)
        {
                if (inputbuffer)
                    xmlFreeParserInputBuffer(inputbuffer);
                htmlFreeParserCtxt(ctx);
                return false;
        }
        if (inputPush(ctx, input) < 0) //doesn't take ownership of input when it fails
        {
                xmlFreeInputStream(input);
                htmlFreeParserCtxt(ctx);
                return false;
        }

        if (enc != XML_CHAR_ENCODING_NONE)
        {
                xmlSwitchEncoding(ctx, enc);
                if (enc == XML_CHAR_ENCODING_UTF8)
                {
                        //Hack to prevent libxml from interpreting META tags when we already explicitly indicated the character set
                        if (ctx->input->encoding)
                            xmlFree((xmlChar *) ctx->input->encoding);
                        ctx->input->encoding = xmlStrdup((xmlChar*)"UTF-8");
                }
        }

        htmlCtxtUseOptions(ctx, HTML_PARSE_RECOVER | HTML_PARSE_NODEFDTD | XML_PARSE_NOERROR | XML_PARSE_NOWARNING | XML_PARSE_NONET | XML_PARSE_NODICT | (noimplied ? HTML_PARSE_NOIMPLIED : 0));

        htmlParseDocument(ctx);

        doc.reset(ctx->myDoc, readonly);
        htmlFreeParserCtxt(ctx);

        if (!GetDocPtr())
            return false;

        from_html = true;
        return true;
}

bool XMLContextReadData::ParseXMLBlob(HSVM *hsvm, HSVM_VariableId blob, HSVM_VariableId encoding, bool readonly)
{
        std::string data;
        if (!ReadWholeBlob(hsvm, blob, &data) || data.empty()) //MakeXMLDocument deals with empty documents
            return false;

        xmlCharEncoding enc = GetEncoding(HSVM_StringGetSTD(hsvm, encoding));

        ScopedXMLErrorCatcher catcher(&errorcatcher);

        MemoryReader reader(data);
        xmlParserCtxtPtr ctx = xmlCreateIOParserCtxt(NULL, NULL, &MemoryReader::Read, NULL, &reader, XML_CHAR_ENCODING_NONE); // We'll switch to the correct encoding later
        if (!ctx)
            return false;

        if (enc != XML_CHAR_ENCODING_NONE)
        {
                xmlCharEncodingHandlerPtr handler;
                if (enc == XML_CHAR_ENCODING_UTF8)
                    handler = Blex::XML::GetxmlCopyCharEncodingHandler();
                else
                    handler = xmlGetCharEncodingHandler(enc);
                xmlSwitchToEncoding(ctx, handler);
        }

        xmlCtxtUseOptions(ctx, XML_PARSE_NOERROR | XML_PARSE_NOWARNING | XML_PARSE_NONET | XML_PARSE_NODICT);

        xmlParseDocument(ctx);

        doc.reset(ctx->myDoc, readonly);
        xmlFreeParserCtxt(ctx);
        return GetDocPtr();
}

void XMLContextReadData::GetExternalSchema(HSVM *hsvm, HSVM_VariableId domimpl, const char *URL, const char *ID, Blex::XML::EntityLoader *loader)
{
        HSVM_OpenFunctionCall(hsvm, 3);
        HSVM_CopyFrom(hsvm, HSVM_CallParam(hsvm, 0), domimpl);
        HSVM_StringSetSTD(hsvm, HSVM_CallParam(hsvm, 1), URL ? URL : "");
        HSVM_StringSetSTD(hsvm, HSVM_CallParam(hsvm, 2), ID ? ID : "");
        static const HSVM_VariableType funcargs[3] = { HSVM_VAR_Object, HSVM_VAR_String, HSVM_VAR_String };
        HSVM_VariableId res = HSVM_CallFunction(hsvm, "wh::xml/dom.whlib", "XMLDOMIMPLEMENTATION#__INTERNAL_DOENTITYLOADINTERNAL", HSVM_VAR_Record, 3, funcargs);
        if (!res)
        {
                loader->SetFatalError();
                HSVM_CloseFunctionCall(hsvm);
                return;
        }

        if (HSVM_RecordExists(hsvm, res))
        {
                HSVM_VariableId blobdata = HSVM_RecordGetRef(hsvm, res, HSVM_GetColumnId(hsvm, "DATA"));
                HSVM_VariableId filename = HSVM_RecordGetRef(hsvm, res, HSVM_GetColumnId(hsvm, "FILENAME"));
                if (!blobdata || !filename)
                {
                        HSVM_ReportCustomError(hsvm, "Incorrect return value from XmlDomImplementation::DoEntityLoadInternal");
                        HSVM_CloseFunctionCall(hsvm);
                        return;
                }
                std::unique_ptr< Blex::Stream > stream;
                stream.reset(new HareScript::Interface::InputStream(hsvm, blobdata));

                loader->SetStream(&stream);
                loader->SetPublicFilename(HSVM_StringGetSTD(hsvm, filename));
        }
        HSVM_CloseFunctionCall(hsvm);
}

xmlSchemaPtr XMLContextReadData::ParseAsValidator(HSVM *vm, HSVM_VariableId domimpl)
{
        XMLDocRef::Data *data = doc.get();
        if (!data)
           return 0;

        {
                XMLDocRef::Data::LockedSecureData::WriteRef lock(data->sdata);
                if (lock->schema)
                    return lock->schema;
        }

        xmlSchemaPtr xsdschema = NULL;
        xmlSchemaParserCtxtPtr xsd_ctx = xmlSchemaNewDocParserCtxt(GetDocPtr());
        xmlSchemaSetParserStructuredErrors(xsd_ctx, HareScript::Xml::HandleXMLError, &errorcatcher);
        Blex::XML::PushEntityLoader(std::bind(&XMLContextReadData::GetExternalSchema, this, vm, domimpl, std::placeholders::_1, std::placeholders::_2, std::placeholders::_3));
        xsdschema = xmlSchemaParse(xsd_ctx);
        bool error = !Blex::XML::PopEntityLoader();
        xmlSchemaFreeParserCtxt(xsd_ctx);

        if (error)
        {
                xmlSchemaFree(xsdschema);
                return 0;
        }

        {
                XMLDocRef::Data::LockedSecureData::WriteRef lock(data->sdata);
                if (!lock->schema)
                    lock->schema = xsdschema;
                else
                   xmlSchemaFree(xsdschema);
        }
        return xsdschema;
}

void XMLContextReadData::SetIsUnlinkedHead(xmlNodePtr node, bool unlinked)
{
        if (!doc.get())
            return;

        if (unlinked)
            doc.get()->unlinkedheads.insert(node);
        else
            doc.get()->unlinkedheads.erase(node);
}


} // End of namespace Xml
} // End of namespace HareScript

//---------------------------------------------------------------------------

extern "C" {

// Function which register DOM-object-specific functions and contexts (implemented
// in xml_domobjects.cpp)
int RegisterDomObjectFunctions(HSVM_RegData *regdata);

BLEXLIB_PUBLIC int XMLEntryPoint(HSVM_RegData *regdata,void*)
{
        Blex::XML::SetCatalogBase( Blex::MergePath(HSVM_GetResourcesPath(regdata),"xml") );

        // Register DOM object functions and contexts
        if (!RegisterDomObjectFunctions(regdata))
            return 0;

        return 1;
}

} //end extern "C"
