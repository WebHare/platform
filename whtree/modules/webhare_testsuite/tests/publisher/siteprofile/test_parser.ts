import * as test from "@webhare/test-backend";
import { readAndParseSiteProfile } from "@mod-publisher/lib/internal/siteprofiles/parser";
import { CSPMemberType } from "@webhare/whfs/src/siteprofiles";
import { getExtractedHSConfig } from "@mod-system/js/internal/configuration";
import type { WHFSTypeName } from "@webhare/whfs";

async function parseSP(content: string) {
  return await readAndParseSiteProfile("mod::webhare_testsuite/tests/publisher/siteprofile/data/test.siteprl.yml", { overridetext: content });
}

async function testSPCompiler() {
  const csp = getExtractedHSConfig("siteprofiles");
  const basetestjs_yamlrules = csp.applies.filter(rule => rule.siteprofile.endsWith("/basetestjs.siteprl.yml"));
  test.assert(basetestjs_yamlrules.length >= 7, "Expected to find at least 7 rules, got " + basetestjs_yamlrules.length);
}

async function testSPYaml() {
  test.eqPartial({
    contenttypes: [
      {
        namespace: 'webhare_testsuite:my_types.test_type' as WHFSTypeName,
        scopedtype: 'webhare_testsuite:my_types.test_type' as WHFSTypeName,
        type: 'contenttype',
        title: "webhare_testsuite:base.gid.test_type.test_type",
        yaml: true,
        members:
          [
            {
              name: 'number_field',
              jsname: "numberField",
              type: CSPMemberType.Integer,
              title: "webhare_testsuite:base.gid.test_type.number_field",
              comment: "Got a comment",
              constraints: {
                valueType: "integer",
                minValue: -217483648,
                maxValue: 217483647
              }
            },
            {
              name: 'other_field',
              jsname: 'otherField',
              type: CSPMemberType.String,
              title: ":My other field",
              layout: 'section'
            },
            {
              name: 'array_field', type: CSPMemberType.Array, children:
                [
                  {
                    name: 'sub_field',
                    jsname: "subField",
                    type: CSPMemberType.String,
                    title: "webhare_testsuite:base.gid.test_type.sub_field"
                  }, {
                    name: 'record_field',
                    jsname: "recordField",
                    type: CSPMemberType.Record,
                    title: "webhare_testsuite:base.gid.test_type.record_field",
                    children: [
                      { jsname: "subImageField", type: CSPMemberType.File, title: "webhare_testsuite:base.gid.test_type.sub_image_field" },
                      {
                        jsname: "subArrayField", type: CSPMemberType.Array, children: [
                          {
                            jsname: "subRecordField", children: [{ jsname: "subSubString" }]
                          }
                        ]
                      }
                    ]
                  }
                ]
            }
          ]
      },
      {
        namespace: 'https://www.webhare.net/xmlns/webhare_testsuite/my_types/test_type2' as WHFSTypeName,
        scopedtype: 'webhare_testsuite:my_types.test_type2' as WHFSTypeName,
        type: 'contenttype',
        title: "webhare_testsuite:base.gid.tt2.test_type2",
        members:
          [{ name: 'string_field', type: CSPMemberType.String, title: "webhare_testsuite:base.gid.tt2.string_field" }]
      }
    ]
  }, await parseSP(`---
typeGroup: my_types
gid: base.gid
types:
  test_type:
    members:
      numberField:
        type: integer
        comment: Got a comment
      otherField:
        type: string
        title: My other field
        layout: section
      arrayField:
        type: array
        members:
          subField:
            type: string
          recordField:
            type: record
            members:
              subImageField:
                type: file
              subArrayField:
                type: array
                members:
                  subRecordField:
                    type: record
                    members:
                      subSubString:
                        type: string
  test_type2:
    gid: .tt2
    namespace: https://www.webhare.net/xmlns/webhare_testsuite/my_types/test_type2
    members:
      stringField:
        type: string
`));

  // Test no attempted tid generation if no base gids given
  test.eqPartial({
    contenttypes: [
      {
        namespace: 'webhare_testsuite:my_types.test_type' as WHFSTypeName,
        title: "",
        members:
          [
            {
              jsname: "numberField",
              title: ""
            }
          ]
      }
    ]
  }, await parseSP(`---
typeGroup: my_types
types:
  test_type:
    members:
      numberField:
        type: integer
`));

  // Test longer names, partial tids
  test.eqPartial({
    contenttypes: [
      {
        title: "webhare_testsuite:root.sub.test_type.test_type",
        members: [
          { title: "webhare_testsuite:root.sub.test_type.field1" },
          { title: "webhare_testsuite:root.sub.test_type.fld2" }
        ]
      },
      {
        title: "webhare_testsuite:root.sub.test_type2.type2",
        members: [
          { title: "webhare_testsuite:root.sub.test_type2.field1" },
          { title: "webhare_testsuite:root.sub.test_type2.fld2" },
          {
            title: "webhare_testsuite:root.sub.test_type2.record_field",
            children: [
              {
                title: "webhare_testsuite:root.sub.test_type2.m1",
                children: [
                  { title: "webhare_testsuite:root.sub.test_type2.m1a" },
                  { title: "webhare_testsuite:root.sub.test_type2.member1bee" }
                ]
              }
            ]
          },
        ]
      },
      {
        title: "webhare_testsuite:root.tt3.type3",
        members: [
          { title: "webhare_testsuite:root.tt3.field1" },
          { title: "webhare_testsuite:root.tt3.fld2" },
          {
            title: "webhare_testsuite:root.tt3.record_field",
            children: [
              {
                title: "webhare_testsuite:root.tt3.submembers.m1",
                children: [
                  { title: "webhare_testsuite:root.tt3.submembers.m1a" },
                  { title: "webhare_testsuite:root.tt3.submembers.deepersubs.member1bee" }
                ]
              }
            ]
          },
        ]
      }
    ]
  }, await parseSP(`---
gid: root
types:
  sub.test_type:
    members:
      field1:
        type: string
      field2:
        tid: .fld2
        type: string
  sub.test_type2:
    tid: .type2
    members:
      field1:
        type: string
      field2:
        tid: .fld2
        type: string
      recordField:
        type: record
        members:
          m1:
            type: array
            members:
              m1a:
                type: string
              m1b:
                type: string
                tid: .member1bee

  sub.test_gid3:
    gid: .tt3
    tid: .type3
    members:
      field1:
        type: string
      field2:
        tid: .fld2
        type: string
      recordField:
        type: record
        members:
          m1:
            type: array
            gid: .submembers
            members:
              m1a:
                type: string
              m1b:
                type: string
                gid: .deepersubs
                tid: .member1bee
`));

  // Test basic extendproperties
  test.eqPartial({
    contenttypes: [
      {
        scopedtype: 'webhare_testsuite:my_types.test_type' as WHFSTypeName,
      }
    ],
    applyrules: [
      {
        tos: [
          {
            whfstype: 'http://www.webhare.net/xmlns/publisher/richdocumentfile' as WHFSTypeName,
            whfspathmask: "*seofiles*"
          }
        ],
        applyindex: 0,
        baseproperties: {
          description: false, seotitle: true, haslist: ["DESCRIPTION", "ISUNLISTED", "KEYWORDS", "NOARCHIVE", "NOFOLLOW", "NOINDEX", "REQUIRETITLE", "SEOTITLE", "SEOTAB", "PAGEHEADING"]
        },
        yaml: true,
        extendproperties: [
          {
            contenttype: 'webhare_testsuite:my_types.test_type',
            layout: ['folksonomy', 'numberField']
          }, {
            contenttype: 'http://www.webhare.net/xmlns/example/somelegacytype',
            layout: "all"
          }, {
            contenttype: 'mymod:global.type',
            layout: undefined
          }, {
            contenttype: 'webhare_testsuite:thismod.type',
            layout: undefined
          }, {
            contenttype: 'webhare_testsuite:atype',
            layout: undefined
          }
        ]
      }
    ]

  }, await parseSP(`---
types:
  my_types.test_type:
    members:
      numberField:
        type: integer
      folksonomy:
        type: whfsrefarray
apply:
- to:
    type: http://www.webhare.net/xmlns/publisher/richdocumentfile
    whfsPath: "*seofiles*"
  baseProps: [seotitle,isUnlisted,requireTitle]
  editProps:
    - type: my_types.test_type
      layout: [folksonomy,numberField]
    - type: http://www.webhare.net/xmlns/example/somelegacytype
      layout: all
    - type: mymod:global.type
    - type: thismod.type
    - type: atype
`));

  // Test alternateLanguages baseProp
  const altLangResult = await parseSP(`---
apply:
- to: all
  baseProps:
    alternateLanguages: [ en, nl ]
`);
  test.eqPartial({
    applyrules: [
      {
        baseproperties: { alternatelanguages: ["en", "nl"], haslist: ["ALTERNATELANGUAGES"] }
      }
    ]
  }, altLangResult);
  test.eq([], altLangResult.messages.filter(m => m.message.includes("baseProps")));

  // Language codes must be language tags in their canonical casing
  const badAltLangResult = await parseSP(`---
apply:
- to: all
  baseProps:
    alternateLanguages: [ en_US, EN, nl, english, zh-hant ]
`);
  test.eq([
    { type: "error", message: /Invalid language code 'en_US'/ },
    { type: "error", message: /Invalid language code 'EN'/ },
    { type: "error", message: /Invalid language code 'english'/ },
    { type: "error", message: /Invalid language code 'zh-hant'/ }
  ], badAltLangResult.messages.filter(m => m.message.includes("alternateLanguages")).map(m => ({ type: m.type, message: m.message })));

  // Array form of baseProps should warn about upcoming deprecation
  const arrayFormResult = await parseSP(`---
apply:
- to: all
  baseProps: [seoTitle]
`);
  test.eq([{ type: "warning", line: 4 }], arrayFormResult.messages.filter(m => m.message.includes("baseProps")).map(m => ({ type: m.type, line: m.line })));

  // Old lowercase baseProps names should warn about upcoming deprecation
  const lowercaseResult = await parseSP(`---
apply:
- to: all
  baseProps:
    seotitle: true
    noIndex: true
    noarchive: true
`);
  test.eqPartial([
    { type: "warning", message: /'seotitle'.*'seoTitle'/ },
    { type: "warning", message: /'noarchive'.*'noArchive'/ }
  ], lowercaseResult.messages.filter(m => m.message.includes("baseProps")));
  test.eqPartial({ applyrules: [{ baseproperties: { seotitle: true, noindex: true, noarchive: true } }] }, lowercaseResult);

  // Test input constraint merging
  test.eqPartial({
    rtdtypes: [
      {
        namespace: 'webhare_testsuite:my.type' as WHFSTypeName
      }
    ]
  }, await parseSP(`---
rtdTypes:
  my.type:
    defaultBlockStyle: normal
    blockStyles:
      normal:
        containerTag: p
        textStyles: [b,i,u]
`));



  // Test input constraint merging
  test.eqPartial({
    contenttypes: [
      {
        scopedtype: 'webhare_testsuite:my_types.test_type' as WHFSTypeName,
        members:
          [
            {
              jsname: "numberField",
              type: CSPMemberType.Integer,
              constraints: {
                valueType: "integer",
                minValue: 0
              }
            },
            {
              jsname: "folksonomy"
            }
          ]
      }
    ],
    applyrules: [
      {
        tos: [{ whfstype: 'http://www.webhare.net/xmlns/publisher/richdocumentfile' }],
        applyindex: 0,
        baseproperties: { description: false, seotitle: true, haslist: ["DESCRIPTION", "ISUNLISTED", "KEYWORDS", "NOARCHIVE", "NOFOLLOW", "NOINDEX", "REQUIRETITLE", "SEOTITLE", "SEOTAB", "PAGEHEADING"] },
        yaml: true,
        extendproperties: [
          {
            contenttype: 'webhare_testsuite:my_types.test_type',
            override: Object.entries({
              'numberField': {
                constraints: {
                  //NOTE the parser doesn't merge constraints between editProps and Type yet, they may be in different files
                  maxValue: 100
                }
              }
            })
          }
        ]
      }
    ]
  }, await parseSP(`---
typeGroup: my_types
types:
  test_type:
    members:
      numberField:
        type: integer
        constraints:
          minValue: 0
      folksonomy:
        type: whfsrefarray
apply:
- to:
    type: http://www.webhare.net/xmlns/publisher/richdocumentfile
  baseProps: [seoTitle]
  editProps:
    - type: test_type
      override:
         numberField:
          constraints:
            maxValue: 100
      `));


  // Test explicit components
  test.eqPartial({
    contenttypes: [
      {
        scopedtype: 'webhare_testsuite:my_types.sub.test_type' as WHFSTypeName,
        members:
          [
            {
              jsname: "whUser",
              type: CSPMemberType.String,
              component: {
                ns: "http://www.webhare.net/xmlns/system/components",
                component: "selectuser",
                yamlprops: { input_kind: "wrdGuid" }
              }
            }
          ]
      }
    ],
    applyrules: [
      {
        tos: [{ whfstype: 'http://www.webhare.net/xmlns/publisher/richdocumentfile' }],
        applyindex: 0,
        baseproperties: { description: false, isunlisted: true, seotitle: true, haslist: ["ISUNLISTED", "SEOTAB", "SEOTITLE"], seotab: true },
        yaml: true,
        extendproperties: [
          {
            contenttype: 'webhare_testsuite:sub.test_type',
            override: Object.entries({
              'numberField': {
                constraints: {
                  //NOTE the parser doesn't merge constraints between editProps and Type yet, they may be in different files
                  maxValue: 100
                },
                props: { "empty_value": 5 },
                layout: 'section' as const
              }
            })
          }
        ]
      }
    ]
  }, await parseSP(`---
typeGroup: my_types
types:
  sub.test_type:
    members:
      whUser:
        type: string
        title: WH User
        component:
          "http://www.webhare.net/xmlns/system/components#selectuser":
            inputKind: wrdGuid
apply:
- to:
    type: http://www.webhare.net/xmlns/publisher/richdocumentfile
  baseProps:
    isUnlisted: true
    seoTitle: true
    seoTab:
      requireRight: publisher:pinning
  editProps:
    - type: sub.test_type
      override:
        numberField:
          layout: section
          constraints:
            maxValue: 100
          props:
            emptyValue: 5
      `));

  // Test explicit components - <line>
  test.eqPartial({
    contenttypes: [
      {
        members:
          [
            {
              jsname: "multiField",
              type: CSPMemberType.Record,
              title: ":Mullti field",
              children: [
                { jsname: "num1", type: CSPMemberType.Integer },
                { jsname: "num2", type: CSPMemberType.Integer }
              ],
              component: {
                component: "__yamlholder",
                yamlprops: {
                  lines: [
                    {
                      line: {
                        parts: [
                          { textedit: { name: "num1", value_type: "integer" } },
                          { text: { value: " to " } },
                          { textedit: { name: "num2", value_type: "integer" } }
                        ]
                      }
                    }
                  ]
                }
              }
            }
          ]
      }
    ]
  }, await parseSP(`---
typeGroup: my_types
types:
  test_type:
    members:
      multiField:
        type: record
        title: Mullti field
        members:
          num1:
            type: integer
          num2:
            type: integer
        lines:
        - line:
            parts:
            - textedit:
                name: num1
                valueType: integer
            - text:
                value: " to "
            - textedit:
                name: num2
                valueType: integer
      `));

  // Test tids in components: 'tid' (title) and '...Tid' properties are resolved to full tids, at any depth
  test.eqPartial({
    contenttypes: [
      {
        members:
          [
            {
              jsname: "tidField",
              component: {
                component: "textedit",
                yamlprops: {
                  tid: "webhare_testsuite:root.sub.test_type.lbl",
                  empty_text_tid: "webhare_testsuite:abs.empty",
                  hint_tid: "~yes",
                  placeholder_tid: "othermod:x.y",
                  label_tid: ":Literal text",
                  value_constraints: { max_bytes: 10 }
                }
              }
            },
            {
              jsname: "tidLines",
              component: {
                component: "__yamlholder",
                yamlprops: {
                  lines: [
                    {
                      line: {
                        parts: [
                          { textedit: { name: "a", tid: "webhare_testsuite:root.sub.test_type.part_a" } },
                          { text: { value_tid: "webhare_testsuite:root.sub.test_type.sep" } }
                        ]
                      }
                    }
                  ]
                }
              }
            }
          ]
      }
    ],
    applyrules: [
      {
        extendproperties: [
          {
            override: [["tidField", { props: { empty_text_tid: "webhare_testsuite:override.empty" } }]]
          }
        ]
      }
    ]
  }, await parseSP(`---
gid: root
types:
  sub.test_type:
    members:
      tidField:
        type: string
        component:
          textedit:
            tid: .lbl
            emptyTextTid: webhare_testsuite:abs.empty
            hintTid: ~yes
            placeholderTid: othermod:x.y
            labelTid: ":Literal text"
            valueConstraints:
              maxBytes: 10
      tidLines:
        type: string
        lines:
        - line:
            parts:
            - textedit:
                name: a
                tid: .part_a
            - text:
                valueTid: .sep
apply:
- to:
    type: http://www.webhare.net/xmlns/publisher/richdocumentfile
  editProps:
    - type: sub.test_type
      override:
        tidField:
          props:
            emptyTextTid: webhare_testsuite:override.empty
      `));

  //Tids starting with a letter or underscore are relative to the module, and don't need a gid
  const moduleTidResult = await parseSP(`---
types:
  sub.test_type:
    members:
      tidField:
        type: string
        component:
          textedit:
            emptyTextTid: common.aspectratio
            hintTid: _internal.hint
      `);
  test.eq([], moduleTidResult.messages.filter(m => m.type === "error"));
  test.eqPartial([{ members: [{ component: { yamlprops: { empty_text_tid: "webhare_testsuite:common.aspectratio", hint_tid: "webhare_testsuite:_internal.hint" } } }] }], moduleTidResult.contenttypes);

  //Tids starting with a '.' are relative to the gid, so they require one
  const noGidResult = await parseSP(`---
types:
  sub.test_type:
    members:
      tidField:
        type: string
        component:
          textedit:
            emptyTextTid: .none
      `);
  test.eq([{ type: "error", message: /without a gid/ }], noGidResult.messages.map(m => ({ type: m.type, message: m.message })));

  //Anything else is invalid
  const invalidTidResult = await parseSP(`---
gid: root
types:
  sub.test_type:
    members:
      tidField:
        type: string
        component:
          textedit:
            emptyTextTid: -none
      `);
  test.eq([{ type: "error", message: /Invalid tid '-none'/ }], invalidTidResult.messages.map(m => ({ type: m.type, message: m.message })));

  await test.throws(/cannot be combined with 'title'/, parseSP(`---
gid: root
types:
  sub.test_type:
    members:
      tidField:
        type: string
        component:
          textedit:
            title: Literal
            tid: .lbl
      `));

  // Test widget type and setWidget
  test.eqPartial({
    contenttypes: [
      {
        scopedtype: 'webhare_testsuite:widgets.coolblock' as WHFSTypeName,
        filetype: {
          generatepreview: true
        },
        isembeddedobjecttype: true,
        type: "widgettype",
        embedtype: "block",
        onrenderwidget: 'mod::webhare_testsuite/js/widgets/builtin.ts#renderCoolBlockWidget'
      }
    ],
    applyrules: [
      {
        tos: [
          {
            pathmask: '/news/*',
          }
        ],
        yaml: true,
        setwidget: [
          {
            contenttype: "webhare_testsuite:widgets.coolblock",
            onrenderwidget: "mod::webhare_testsuite/js/widgets/builtin.ts#renderCoolBlockWidgetForNews"
          }
        ]
      }
    ]

  }, await parseSP(`---
types:
  widgets.coolblock:
    metaType: blockWidget
    editor:
      tabsExtension: /tolliumapps/widgets/widget.screens.xml#coolblock
    onRenderWidget: /js/widgets/builtin.ts#renderCoolBlockWidget
    members:
      data:
        type: string
apply:
  - to:
      sitePath: /news/*
    comment: Override widget rendering in news section
    setWidget:
      widgets.coolblock:
        onRenderWidget: /js/widgets/builtin.ts#renderCoolBlockWidgetForNews

`));

  // Test onDraft
  test.eqPartial({
    contenttypes: [
      {
        scopedtype: 'webhare_testsuite:type1' as WHFSTypeName,
        cloneonarchive: true,
        cloneoncopy: true,
        workflow: true
      },
      {
        scopedtype: 'webhare_testsuite:type2' as WHFSTypeName,
        cloneonarchive: true,
        cloneoncopy: true,
        workflow: true
      }
    ]
  }, await parseSP(`
types:
  type1:
    kind: page
    clone: onCopy
    workflow: true
  type2:
    kind: page
    clone: onDraft
`));



  //TODO add a file or foldertype and use that to prove 'apply to type:' works for a scoped type
  //     for backwardscompat/clarity no harm in separating old filetype/foldertype matching from new scopedtype matching,
  //     especially as reusing old types also requires matching their wildcard/glob rules
}

async function testComplexTo() {
  // Test explicit components
  test.eqPartial({
    applyrules: [
      {
        yaml: true,
        tos: [
          {
            type: "and",
            criteria: [
              {
                type: "to",
                match_file: true,
              }, {
                type: "not",
                criteria: [
                  {
                    type: "and",
                    criteria: [
                      {
                        type: "to",  //isIndex
                        match_file: true,
                        match_index: true
                      }, {
                        type: "to", //parenPath /
                        parentmask: "/"
                      }
                    ]
                  }
                ]
              }, {
                type: "not",
                criteria: [
                  {
                    type: "or",
                    criteria: [
                      {
                        type: "to",
                        whfstype: "https://example.nl/innovations"
                      },
                      {
                        type: "to",
                        parenttype: "https://example.nl/programfolder"
                      }
                    ]
                  }
                ]
              }, {
                type: "not",
                criteria: [
                  {
                    type: "testdata",
                    typedef: "https://example.nl/page",
                    target: "self",
                    membername: "header_content_per_slide",
                    value: "true"
                  }
                ]
              }, {
                type: "not",
                criteria: [
                  {
                    type: "testdata",
                    typedef: "webhare_testsuite:localtype",
                    target: "self",
                    membername: "localmember",
                    value: "true"
                  }
                ]
              }
            ]
          }
        ],
        userdata: [{ key: "webhare_testsuite:match_first", value: "Yes" }]
      },
    ]
  }, await parseSP(`---
apply:
- to:
    and:
    - isFile
    - not:
        and:
        - isIndex
        - parentPath: /
    - not:
        or:
        - type: https://example.nl/innovations
        - parentType: https://example.nl/programfolder
    - not:
        testSetting:
          target: self
          type: https://example.nl/page
          member: headerContentPerSlide
          value: "true"
    - not:
        testSetting:
          target: self
          type: localtype
          member: localmember
          value: "true"
  userData:
    matchFirst: "Yes"
`));
}

test.runTests([
  testSPCompiler,
  testSPYaml,
  testComplexTo
]);
