# nws-weather-mcp-server - Directory Structure

Generated on: 2026-12-29 19:21:27

```text
nws-weather-mcp-server/
├── .claude-plugin/
│   └── plugin.json
├── .codex-plugin/
│   ├── mcp.json
│   └── plugin.json
├── .github/
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   ├── config.yml
│   │   └── feature_request.yml
│   ├── workflows/
│   │   └── codeql.yml
│   ├── CODE_OF_CONDUCT.md
│   ├── CONTRIBUTING.md
│   ├── FUNDING.yml
│   └── SECURITY.md
├── .vscode/
│   ├── extensions.json
│   └── settings.json
├── changelog/
│   ├── 0.10.x/
│   ├── 0.11.x/
│   ├── 0.12.x/
│   ├── 0.13.x/
│   ├── 0.14.x/
│   ├── 0.15.x/
│   ├── 0.5.x/
│   ├── 0.6.x/
│   ├── 0.7.x/
│   ├── 0.8.x/
│   ├── 0.9.x/
│   └── template.md
├── docs/
│   └── design.md
├── framework-skills/
│   ├── add-app-tool/
│   │   └── SKILL.md
│   ├── add-prompt/
│   │   └── SKILL.md
│   ├── add-resource/
│   │   └── SKILL.md
│   ├── add-service/
│   │   └── SKILL.md
│   ├── add-skill/
│   │   └── SKILL.md
│   ├── add-test/
│   │   └── SKILL.md
│   ├── add-tool/
│   │   └── SKILL.md
│   ├── api-auth/
│   │   └── SKILL.md
│   ├── api-canvas/
│   │   └── SKILL.md
│   ├── api-config/
│   │   └── SKILL.md
│   ├── api-context/
│   │   └── SKILL.md
│   ├── api-errors/
│   │   └── SKILL.md
│   ├── api-linter/
│   │   └── SKILL.md
│   ├── api-mirror/
│   │   └── SKILL.md
│   ├── api-services/
│   │   ├── references/
│   │   │   ├── graph.md
│   │   │   ├── llm.md
│   │   │   └── speech.md
│   │   └── SKILL.md
│   ├── api-telemetry/
│   │   └── SKILL.md
│   ├── api-testing/
│   │   └── SKILL.md
│   ├── api-utils/
│   │   ├── references/
│   │   │   ├── formatting.md
│   │   │   ├── parsing.md
│   │   │   └── security.md
│   │   └── SKILL.md
│   ├── api-workers/
│   │   └── SKILL.md
│   ├── code-simplifier/
│   │   └── SKILL.md
│   ├── design-mcp-server/
│   │   └── SKILL.md
│   ├── field-test/
│   │   └── SKILL.md
│   ├── git-wrapup/
│   │   └── SKILL.md
│   ├── maintenance/
│   │   └── SKILL.md
│   ├── orchestrations/
│   │   ├── workflows/
│   │   │   ├── field-test-fix.md
│   │   │   ├── fix-wrapup-release.md
│   │   │   ├── greenfield-build.md
│   │   │   └── maintenance-release.md
│   │   └── SKILL.md
│   ├── polish-docs-meta/
│   │   ├── references/
│   │   │   ├── agent-protocol.md
│   │   │   ├── package-meta.md
│   │   │   ├── readme.md
│   │   │   └── server-json.md
│   │   └── SKILL.md
│   ├── release-and-publish/
│   │   └── SKILL.md
│   ├── release-pr-review/
│   │   └── SKILL.md
│   ├── report-issue-framework/
│   │   └── SKILL.md
│   ├── report-issue-local/
│   │   └── SKILL.md
│   ├── security-pass/
│   │   └── SKILL.md
│   ├── setup/
│   │   └── SKILL.md
│   ├── techniques/
│   │   ├── references/
│   │   │   └── outline-on-overflow.md
│   │   └── SKILL.md
│   └── tool-defs-analysis/
│       └── SKILL.md
├── scripts/
│   ├── build-changelog.ts
│   ├── build.ts
│   ├── check-dependency-specifiers.ts
│   ├── check-docs-sync.ts
│   ├── check-framework-antipatterns.ts
│   ├── check-skill-versions.ts
│   ├── check-skills-sync.ts
│   ├── clean-mcpb.ts
│   ├── clean.ts
│   ├── devcheck.ts
│   ├── install-otel.ts
│   ├── lint-mcp.ts
│   ├── lint-packaging.ts
│   ├── list-skills.ts
│   ├── release-github.ts
│   ├── split-changelog.ts
│   └── tree.ts
├── skills/
│   └── nws-weather-guide/
│       └── SKILL.md
├── src/
│   ├── config/
│   │   └── server-config.ts
│   ├── mcp-server/
│   │   ├── resources/
│   │   │   └── definitions/
│   │   │       ├── alert-types.resource.ts
│   │   │       └── index.ts
│   │   └── tools/
│   │       ├── definitions/
│   │       │   ├── find-stations.tool.ts
│   │       │   ├── get-alert-counts.tool.ts
│   │       │   ├── get-alert.tool.ts
│   │       │   ├── get-forecast.tool.ts
│   │       │   ├── get-observation-history.tool.ts
│   │       │   ├── get-observations.tool.ts
│   │       │   ├── get-office-discussion.tool.ts
│   │       │   ├── get-point-outlooks.tool.ts
│   │       │   ├── get-river-forecast.tool.ts
│   │       │   ├── get-zone-forecast.tool.ts
│   │       │   ├── index.ts
│   │       │   ├── list-alert-types.tool.ts
│   │       │   ├── search-alerts.tool.ts
│   │       │   └── search-storm-reports.tool.ts
│   │       ├── alert-output.ts
│   │       ├── coordinate-aliases.ts
│   │       ├── date-time.ts
│   │       ├── format-utils.ts
│   │       ├── page-limit.ts
│   │       ├── retention.ts
│   │       ├── river-gauge-output.ts
│   │       └── unset-if-blank.ts
│   ├── services/
│   │   ├── nwps/
│   │   │   ├── forecast-outlook.ts
│   │   │   ├── gauge-map.ts
│   │   │   ├── gauge-record.ts
│   │   │   ├── nwps-service.ts
│   │   │   ├── reading.ts
│   │   │   └── types.ts
│   │   ├── nws/
│   │   │   ├── alert-events.ts
│   │   │   ├── grid-layers.ts
│   │   │   ├── interior-point.ts
│   │   │   ├── metar-temperature.ts
│   │   │   ├── nws-service.ts
│   │   │   ├── office-products.ts
│   │   │   ├── outlook-products.ts
│   │   │   ├── product-sections.ts
│   │   │   ├── station-products.ts
│   │   │   ├── types.ts
│   │   │   └── zone-products.ts
│   │   ├── outlooks/
│   │   │   ├── catalog.ts
│   │   │   ├── outlook-service.ts
│   │   │   ├── parsers.ts
│   │   │   └── types.ts
│   │   ├── storm-reports/
│   │   │   ├── event-types.ts
│   │   │   ├── lsr-product.ts
│   │   │   ├── office-time.ts
│   │   │   └── storm-report-service.ts
│   │   ├── upstream/
│   │   │   ├── call-deadline.ts
│   │   │   ├── json-request.ts
│   │   │   └── map-service.ts
│   │   └── geo.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   ├── outlooks/
│   │   │   ├── active-spc-day2-mrgl.json
│   │   │   ├── active-spc-day3-mrgl.json
│   │   │   ├── anchorage-cpc-6-10.json
│   │   │   ├── honolulu-cpc-6-10.json
│   │   │   ├── honolulu-cpc-monthly-precip.json
│   │   │   ├── kansas-dummy-spc-firewx.json
│   │   │   ├── monterey-spc-wx.json
│   │   │   ├── monterey-wpc-ero.json
│   │   │   ├── sanjuan-cpc-6-10.json
│   │   │   ├── seattle-cpc-6-10.json
│   │   │   ├── seattle-cpc-8-14.json
│   │   │   ├── seattle-cpc-monthly-precip.json
│   │   │   ├── seattle-cpc-monthly-temp.json
│   │   │   ├── seattle-cpc-seasonal-precip.json
│   │   │   ├── seattle-cpc-seasonal-temp.json
│   │   │   ├── seattle-spc-firewx.json
│   │   │   └── truckee-wpc-wssi.json
│   │   ├── products/
│   │   │   ├── 1v4-cli.json
│   │   │   ├── abe-taf-ak.json
│   │   │   ├── afc-afd.json
│   │   │   ├── akq-zfp.json
│   │   │   ├── alu-cwf.json
│   │   │   ├── at-two.json
│   │   │   ├── at4-tcd.json
│   │   │   ├── at4-tcp.json
│   │   │   ├── bet-cli.json
│   │   │   ├── bis-fwf.json
│   │   │   ├── box-afd.json
│   │   │   ├── box-srf.json
│   │   │   ├── dvn-sps.json
│   │   │   ├── dy1-swo.json
│   │   │   ├── erd-qpf.json
│   │   │   ├── fai-cli.json
│   │   │   ├── gum-cwf.json
│   │   │   ├── key-zfp.json
│   │   │   ├── lot-hwo.json
│   │   │   ├── lot-nsh.json
│   │   │   ├── lox-afd.json
│   │   │   ├── ls-glf.json
│   │   │   ├── mcd-swo.json
│   │   │   ├── mlb-srf.json
│   │   │   ├── nt4-off.json
│   │   │   ├── nt5-off.json
│   │   │   ├── otx-zfp.json
│   │   │   ├── oun-sps.json
│   │   │   ├── ppg-cwf.json
│   │   │   ├── riw-fwf.json
│   │   │   ├── sea-cli.json
│   │   │   ├── sea-taf.json
│   │   │   ├── sew-afd.wire.json
│   │   │   ├── sew-cwf.json
│   │   │   ├── sew-zfp.json
│   │   │   ├── slc-afd.json
│   │   │   ├── sto-zfp-1833.json
│   │   │   ├── sto-zfp.json
│   │   │   └── twc-fwf.json
│   │   ├── rivers/
│   │   │   ├── forecast-ALFW1.json
│   │   │   ├── forecast-AZAO3.json
│   │   │   ├── forecast-BFDF1.json
│   │   │   ├── forecast-CONF1.json
│   │   │   ├── forecast-MWEC1.json
│   │   │   ├── forecast-WCLA3.json
│   │   │   ├── gauge-ACYN4.json
│   │   │   ├── gauge-ALFW1.json
│   │   │   ├── gauge-ALSQ9.json
│   │   │   ├── gauge-AZAO3.json
│   │   │   ├── gauge-BCTU1.json
│   │   │   ├── gauge-BURC1.json
│   │   │   ├── gauge-ESLN8.json
│   │   │   ├── gauge-MWEC1.json
│   │   │   ├── map-forecast.json
│   │   │   ├── map-observed.json
│   │   │   ├── stageflow-BLBA1.json
│   │   │   ├── stageflow-CFNC1.json
│   │   │   ├── stageflow-forecast-MWEC1.json
│   │   │   ├── stageflow-MWEC1.json
│   │   │   └── stageflow-WDSC1.json
│   │   ├── forecast-captures.ts
│   │   ├── nws-responses.ts
│   │   ├── river-upstream.ts
│   │   ├── storm-report-products.ts
│   │   └── storm-report-upstream.ts
│   ├── helpers/
│   │   ├── counter-recorder.ts
│   │   └── fake-timeout-signals.ts
│   ├── http/
│   │   └── error-contract.test.ts
│   ├── prompts/
│   ├── resources/
│   │   └── alert-types.resource.test.ts
│   ├── scripts/
│   │   └── clean-mcpb.test.ts
│   ├── services/
│   │   ├── nwps/
│   │   │   ├── forecast-outlook.test.ts
│   │   │   ├── gauge-map.test.ts
│   │   │   ├── gauge-record.test.ts
│   │   │   ├── nwps-service.test.ts
│   │   │   └── reading.test.ts
│   │   ├── nws/
│   │   │   ├── alert-events.test.ts
│   │   │   ├── forecast-amounts.test.ts
│   │   │   ├── forecast-grid-layers.test.ts
│   │   │   ├── forecast-periods.test.ts
│   │   │   ├── grid-layers.test.ts
│   │   │   ├── interior-point.test.ts
│   │   │   ├── metar-temperature.test.ts
│   │   │   ├── nws-service-extended.test.ts
│   │   │   ├── nws-service.test.ts
│   │   │   ├── office-filing.test.ts
│   │   │   ├── product-sections.test.ts
│   │   │   ├── station-products.test.ts
│   │   │   └── zone-products.test.ts
│   │   ├── outlooks/
│   │   │   ├── outlook-service.test.ts
│   │   │   └── parsers.test.ts
│   │   ├── storm-reports/
│   │   │   ├── event-types.test.ts
│   │   │   ├── lsr-product.test.ts
│   │   │   ├── office-time.test.ts
│   │   │   └── storm-report-service.test.ts
│   │   ├── upstream/
│   │   │   ├── call-deadline.test.ts
│   │   │   ├── json-request-pacing.test.ts
│   │   │   ├── json-request.test.ts
│   │   │   └── map-service.test.ts
│   │   └── geo.test.ts
│   └── tools/
│       ├── count-vocabulary.test.ts
│       ├── date-time.test.ts
│       ├── find-stations.tool.test.ts
│       ├── format-utils.test.ts
│       ├── fwf-neighbor-office.test.ts
│       ├── get-alert-counts.tool.test.ts
│       ├── get-alert.tool.test.ts
│       ├── get-forecast.tool.test.ts
│       ├── get-observation-history.tool.test.ts
│       ├── get-observations.tool.test.ts
│       ├── get-office-discussion.tool.test.ts
│       ├── get-point-outlooks.tool.test.ts
│       ├── get-river-forecast.tool.test.ts
│       ├── get-zone-forecast.tool.test.ts
│       ├── input-aliases.test.ts
│       ├── list-alert-types.tool.test.ts
│       ├── observation-format.test.ts
│       ├── office-discussion-extended.test.ts
│       ├── office-outlooks.test.ts
│       ├── page-limit.test.ts
│       ├── retention.test.ts
│       ├── search-alerts-extended.test.ts
│       ├── search-alerts-zones.test.ts
│       ├── search-alerts.tool.test.ts
│       ├── search-storm-reports.tool.test.ts
│       ├── security.test.ts
│       ├── upstream-availability-contract.test.ts
│       ├── zone-forecast-extended.test.ts
│       └── zone-forecast-source.test.ts
├── .dockerignore
├── .env.example
├── .gitattributes
├── .gitignore
├── .mcpbignore
├── AGENTS.md
├── biome.json
├── bun.lock
├── bunfig.toml
├── CHANGELOG.md
├── CITATION.cff
├── CLAUDE.md
├── devcheck.config.json
├── Dockerfile
├── LICENSE
├── manifest.json
├── mcp.json
├── package.json
├── plugin.json
├── README.md
├── server.json
├── tsconfig.build.json
├── tsconfig.json
├── tsconfig.scripts.json
└── vitest.config.ts
```

_Note: This tree excludes files and directories matched by .gitignore and default patterns._
