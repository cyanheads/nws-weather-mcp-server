# nws-weather-mcp-server - Directory Structure

Generated on: 2026-12-15 13:42:46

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
│   ├── prune-musl-packages.ts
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
│   │       │   ├── get-zone-forecast.tool.ts
│   │       │   ├── index.ts
│   │       │   ├── list-alert-types.tool.ts
│   │       │   └── search-alerts.tool.ts
│   │       ├── alert-output.ts
│   │       ├── date-time.ts
│   │       ├── format-utils.ts
│   │       ├── page-limit.ts
│   │       ├── retention.ts
│   │       └── unset-if-blank.ts
│   ├── services/
│   │   └── nws/
│   │       ├── call-deadline.ts
│   │       ├── interior-point.ts
│   │       ├── nws-service.ts
│   │       ├── product-sections.ts
│   │       ├── types.ts
│   │       ├── wind-gust.ts
│   │       └── zone-products.ts
│   └── index.ts
├── tests/
│   ├── config/
│   │   └── server-config.test.ts
│   ├── fixtures/
│   │   ├── products/
│   │   │   ├── afc-afd.json
│   │   │   ├── akq-zfp.json
│   │   │   ├── alu-cwf.json
│   │   │   ├── bis-fwf.json
│   │   │   ├── box-afd.json
│   │   │   ├── dvn-sps.json
│   │   │   ├── gum-cwf.json
│   │   │   ├── key-zfp.json
│   │   │   ├── lot-hwo.json
│   │   │   ├── lot-nsh.json
│   │   │   ├── lox-afd.json
│   │   │   ├── ls-glf.json
│   │   │   ├── nt4-off.json
│   │   │   ├── nt5-off.json
│   │   │   ├── otx-zfp.json
│   │   │   ├── oun-sps.json
│   │   │   ├── ppg-cwf.json
│   │   │   ├── riw-fwf.json
│   │   │   ├── sew-afd.wire.json
│   │   │   ├── sew-cwf.json
│   │   │   ├── sew-zfp.json
│   │   │   ├── slc-afd.json
│   │   │   ├── sto-zfp-1833.json
│   │   │   ├── sto-zfp.json
│   │   │   └── twc-fwf.json
│   │   └── nws-responses.ts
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
│   │   └── nws/
│   │       ├── call-deadline.test.ts
│   │       ├── forecast-amounts.test.ts
│   │       ├── interior-point.test.ts
│   │       ├── nws-service-extended.test.ts
│   │       ├── nws-service.test.ts
│   │       ├── product-sections.test.ts
│   │       ├── wind-gust.test.ts
│   │       └── zone-products.test.ts
│   └── tools/
│       ├── count-vocabulary.test.ts
│       ├── date-time.test.ts
│       ├── find-stations.tool.test.ts
│       ├── format-utils.test.ts
│       ├── get-alert-counts.tool.test.ts
│       ├── get-alert.tool.test.ts
│       ├── get-forecast.tool.test.ts
│       ├── get-observation-history.tool.test.ts
│       ├── get-observations.tool.test.ts
│       ├── get-office-discussion.tool.test.ts
│       ├── get-zone-forecast.tool.test.ts
│       ├── list-alert-types.tool.test.ts
│       ├── observation-format.test.ts
│       ├── office-discussion-extended.test.ts
│       ├── page-limit.test.ts
│       ├── retention.test.ts
│       ├── search-alerts-extended.test.ts
│       ├── search-alerts-zones.test.ts
│       ├── search-alerts.tool.test.ts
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
