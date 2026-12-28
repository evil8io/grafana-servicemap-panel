# Changelog

## [0.9.1](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.9.0...v0.9.1) (2026-12-28)


### Bug Fixes

* **deps:** update all non-major dependencies to v13.4.1 ([#67](https://github.com/evil8io/grafana-servicemap-panel/issues/67)) ([6a4fa2d](https://github.com/evil8io/grafana-servicemap-panel/commit/6a4fa2de273170b9dc5061605cff1a0bfbf46cba))


### Miscellaneous Chores

* **deps:** lock file maintenance ([#53](https://github.com/evil8io/grafana-servicemap-panel/issues/53)) ([6f76456](https://github.com/evil8io/grafana-servicemap-panel/commit/6f76456e8ecf2b0bc3aaf7f8d75686412c6259ca))
* **deps:** lock file maintenance ([#68](https://github.com/evil8io/grafana-servicemap-panel/issues/68)) ([82c3983](https://github.com/evil8io/grafana-servicemap-panel/commit/82c398382c27d16bf840b6c83eb3a5738377d0e8))
* **deps:** update all non-major dependencies ([#55](https://github.com/evil8io/grafana-servicemap-panel/issues/55)) ([70b1636](https://github.com/evil8io/grafana-servicemap-panel/commit/70b16362a9e86b6c3311593d45c7998a63194330))
* **deps:** update dependency prek to v0.6.2 ([#64](https://github.com/evil8io/grafana-servicemap-panel/issues/64)) ([e92dc6a](https://github.com/evil8io/grafana-servicemap-panel/commit/e92dc6af8fafdbfdd0019bb4eb193ad96eb98003))
* **deps:** update grafana/grafana docker tag to v13.4.1 ([#65](https://github.com/evil8io/grafana-servicemap-panel/issues/65)) ([c8ab067](https://github.com/evil8io/grafana-servicemap-panel/commit/c8ab067c405f79c2721eb19ae1f907142749f0d8))
* **deps:** update jdx/mise-action action to v5.7.0 ([#66](https://github.com/evil8io/grafana-servicemap-panel/issues/66)) ([3f5413b](https://github.com/evil8io/grafana-servicemap-panel/commit/3f5413b2858c61deea457142d9055de8c93a46aa))

## [0.9.0](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.8.0...v0.9.0) (2026-12-22)


### Features

* show web pages and mobile apps as clients outside of the groups ([#61](https://github.com/evil8io/grafana-servicemap-panel/issues/61)) ([aed97bc](https://github.com/evil8io/grafana-servicemap-panel/commit/aed97bc6c4455dec4e5eb73e9141d7487e262492))


### Bug Fixes

* use the spans of the callers for databases and failed calls, and show a Kafka broker one time ([#60](https://github.com/evil8io/grafana-servicemap-panel/issues/60)) ([6032904](https://github.com/evil8io/grafana-servicemap-panel/commit/6032904f1a130903545f5c633eff086565303d3b))

## [0.8.0](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.7.4...v0.8.0) (2026-12-22)


### Features

* focus on any service or group from one list, and limit the hints to the focus ([#56](https://github.com/evil8io/grafana-servicemap-panel/issues/56)) ([a7a6e9b](https://github.com/evil8io/grafana-servicemap-panel/commit/a7a6e9bac123f47461df3f8b2219027febf6cb25))
* show readable label names for the groups and in the option "Group by" ([6c58f6a](https://github.com/evil8io/grafana-servicemap-panel/commit/6c58f6a780517d555451ced17fc94b9ebb5d4dde))
* show the CPU and memory of the pods, and what the slow calls have in common ([#59](https://github.com/evil8io/grafana-servicemap-panel/issues/59)) ([6c58f6a](https://github.com/evil8io/grafana-servicemap-panel/commit/6c58f6a780517d555451ced17fc94b9ebb5d4dde))
* use less space for the map, and put entry points first and databases last ([#57](https://github.com/evil8io/grafana-servicemap-panel/issues/57)) ([5dc56c6](https://github.com/evil8io/grafana-servicemap-panel/commit/5dc56c6cba77e78f3ec5cdc7063c10b87411179e))


### Bug Fixes

* hide the hosts that are not in the traces of the focus ([6c58f6a](https://github.com/evil8io/grafana-servicemap-panel/commit/6c58f6a780517d555451ced17fc94b9ebb5d4dde))
* keep the keyboard focus on a group that opens or closes ([6c58f6a](https://github.com/evil8io/grafana-servicemap-panel/commit/6c58f6a780517d555451ced17fc94b9ebb5d4dde))
* show a message broker one time, and separate databases that have only the name of their type ([#58](https://github.com/evil8io/grafana-servicemap-panel/issues/58)) ([e6b2cac](https://github.com/evil8io/grafana-servicemap-panel/commit/e6b2cacc35d7984584d9a2e077eb537682cff451))
* show one card for a service when some of its calls do not have a namespace ([6c58f6a](https://github.com/evil8io/grafana-servicemap-panel/commit/6c58f6a780517d555451ced17fc94b9ebb5d4dde))


### Miscellaneous Chores

* **deps:** update googleapis/release-please-action action to v5.0.4 ([#49](https://github.com/evil8io/grafana-servicemap-panel/issues/49)) ([082be69](https://github.com/evil8io/grafana-servicemap-panel/commit/082be69d73402edec3a51ec2bce7dbe3f2c0e592))
* **renovate:** merge non-major updates after the checks pass ([#52](https://github.com/evil8io/grafana-servicemap-panel/issues/52)) ([147e9c7](https://github.com/evil8io/grafana-servicemap-panel/commit/147e9c7ee3a16f65268d8d30872c6a109b331875))

## [0.7.4](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.7.3...v0.7.4) (2026-12-17)


### Bug Fixes

* search for the latest traces ([#47](https://github.com/evil8io/grafana-servicemap-panel/issues/47)) ([4273b96](https://github.com/evil8io/grafana-servicemap-panel/commit/4273b96b3a4267d372a0df3de2b15641fc58fe31))

## [0.7.3](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.7.2...v0.7.3) (2026-12-17)


### Bug Fixes

* find the related services of a consumer that stopped ([#45](https://github.com/evil8io/grafana-servicemap-panel/issues/45)) ([a327bee](https://github.com/evil8io/grafana-servicemap-panel/commit/a327bee0f4eb642b9d6817f4de442f827c38e66c))

## [0.7.2](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.7.1...v0.7.2) (2026-12-17)


### Bug Fixes

* find a consumer that stopped in the last 24 hours with each time range ([#43](https://github.com/evil8io/grafana-servicemap-panel/issues/43)) ([e2e5d81](https://github.com/evil8io/grafana-servicemap-panel/commit/e2e5d8138bed05ae9ac5118e0a5cbcf64a928bac))

## [0.7.1](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.7.0...v0.7.1) (2026-12-17)


### Bug Fixes

* hide the hosts that are not in the same traces as the focus ([#41](https://github.com/evil8io/grafana-servicemap-panel/issues/41)) ([8723b29](https://github.com/evil8io/grafana-servicemap-panel/commit/8723b29ca3e960f7d3b7827c47bd68ee864ec795))

## [0.7.0](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.6.2...v0.7.0) (2026-12-17)


### Features

* show consumers that stopped, and place databases and IP addresses in their namespace ([#39](https://github.com/evil8io/grafana-servicemap-panel/issues/39)) ([961f92c](https://github.com/evil8io/grafana-servicemap-panel/commit/961f92ce742bf4501387275d051a11eaf7a82ca3))

## [0.6.2](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.6.1...v0.6.2) (2026-12-17)


### Bug Fixes

* show a message broker one time, in its namespace ([#37](https://github.com/evil8io/grafana-servicemap-panel/issues/37)) ([c52198e](https://github.com/evil8io/grafana-servicemap-panel/commit/c52198ef173acf1ec512415ee4de902efd0b0acf))

## [0.6.1](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.6.0...v0.6.1) (2026-12-17)


### Bug Fixes

* show the slowdown of a service when only its callers see errors ([#35](https://github.com/evil8io/grafana-servicemap-panel/issues/35)) ([dcab3a8](https://github.com/evil8io/grafana-servicemap-panel/commit/dcab3a8c0eb19b4f5d05d7757e5ee6b4ac2701fa))

## [0.6.0](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.5.0...v0.6.0) (2026-12-17)


### Features

* parse the logs of the links to Explore as JSON and logfmt ([#32](https://github.com/evil8io/grafana-servicemap-panel/issues/32)) ([de74210](https://github.com/evil8io/grafana-servicemap-panel/commit/de74210cf63da406a8b983b56cc59e4e23b4aa7f))
* take the errors of a service from its own spans and place short host names ([#34](https://github.com/evil8io/grafana-servicemap-panel/issues/34)) ([d89942e](https://github.com/evil8io/grafana-servicemap-panel/commit/d89942e48e9c39e53d84377e58d2032b71f25b05))

## [0.5.0](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.4.0...v0.5.0) (2026-12-17)


### Features

* mark a service with few requests when most of them fail ([#30](https://github.com/evil8io/grafana-servicemap-panel/issues/30)) ([17f053b](https://github.com/evil8io/grafana-servicemap-panel/commit/17f053b8159706a7e64f7149a22e8fd53b25e0ce))
* open trace links at the span with the error and give the top errors a menu ([#29](https://github.com/evil8io/grafana-servicemap-panel/issues/29)) ([70d4236](https://github.com/evil8io/grafana-servicemap-panel/commit/70d4236fda5207e2815f284c8895ef30cc66618b))
* show error messages of failed spans and link the top errors to their traces ([#27](https://github.com/evil8io/grafana-servicemap-panel/issues/27)) ([df015df](https://github.com/evil8io/grafana-servicemap-panel/commit/df015df3c864e52c42af93249f9860f0a93fd8b2))
* show which caller of a database has the problem ([#28](https://github.com/evil8io/grafana-servicemap-panel/issues/28)) ([07d403d](https://github.com/evil8io/grafana-servicemap-panel/commit/07d403d90021bac3f073d1f964ece41bb5b1964b))


### Bug Fixes

* find the traces of a database that has an IP address as its name ([#31](https://github.com/evil8io/grafana-servicemap-panel/issues/31)) ([5227da5](https://github.com/evil8io/grafana-servicemap-panel/commit/5227da5af0821f30953e43cb323a2e1031944dfa))


### Miscellaneous Chores

* **deps:** replace actions/attest-build-provenance action with actions/attest v4.2.2 ([#21](https://github.com/evil8io/grafana-servicemap-panel/issues/21)) ([a3385c0](https://github.com/evil8io/grafana-servicemap-panel/commit/a3385c02929e86a51e1cae64064a45eed27c6bb3))

## [0.4.0](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.3.1...v0.4.0) (2026-12-17)


### Features

* find the relations of a proxy and move the focus with a list ([#24](https://github.com/evil8io/grafana-servicemap-panel/issues/24)) ([f9f5933](https://github.com/evil8io/grafana-servicemap-panel/commit/f9f593361bafba591414b13e911a5873d68a1c26))

## [0.3.1](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.3.0...v0.3.1) (2026-12-17)


### Bug Fixes

* show all messages of a message broker ([#22](https://github.com/evil8io/grafana-servicemap-panel/issues/22)) ([bdad516](https://github.com/evil8io/grafana-servicemap-panel/commit/bdad5162302f61a7aeaee760e19955f863cb8244))

## [0.3.0](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.2.0...v0.3.0) (2026-12-16)


### Features

* add options for dashboards and ignore problems of services with few requests ([#20](https://github.com/evil8io/grafana-servicemap-panel/issues/20)) ([5ad6dbe](https://github.com/evil8io/grafana-servicemap-panel/commit/5ad6dbe9ea77f3cc023d86731d3c058e319defdd))


### Bug Fixes

* keep the lines of the map after a refresh in the background ([#18](https://github.com/evil8io/grafana-servicemap-panel/issues/18)) ([2b4719a](https://github.com/evil8io/grafana-servicemap-panel/commit/2b4719a2f8b1a231e7cf3963fd593fae361b4b8b))

## [0.2.0](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.1.1...v0.2.0) (2026-12-16)


### Features

* limit the load on the metric store, Tempo, and Loki ([#17](https://github.com/evil8io/grafana-servicemap-panel/issues/17)) ([5499bd1](https://github.com/evil8io/grafana-servicemap-panel/commit/5499bd1db6a9c87a21bba3ae7f352e93521dc9e3))
* show logos of languages, databases, and cloud providers ([#15](https://github.com/evil8io/grafana-servicemap-panel/issues/15)) ([abcab19](https://github.com/evil8io/grafana-servicemap-panel/commit/abcab19e2a888e445768b7795c4443e76aa6d4b8))

## [0.1.1](https://github.com/evil8io/grafana-servicemap-panel/compare/v0.1.0...v0.1.1) (2026-12-16)


### Bug Fixes

* explain a slow service that does not send traces ([#12](https://github.com/evil8io/grafana-servicemap-panel/issues/12)) ([ee04d24](https://github.com/evil8io/grafana-servicemap-panel/commit/ee04d245a7c56f724467ab5a879b0909b2137c14))
* ignore a higher share of errors that chance explains ([#13](https://github.com/evil8io/grafana-servicemap-panel/issues/13)) ([24650a5](https://github.com/evil8io/grafana-servicemap-panel/commit/24650a5d50079afaf8c4e96d4cc4fa06645ce5f9))

## 0.1.0 (2026-12-16)


### Features

* add the service map panel ([#10](https://github.com/evil8io/grafana-servicemap-panel/issues/10)) ([1706155](https://github.com/evil8io/grafana-servicemap-panel/commit/17061555dd10f4bcf8157482271e78e4e166376a))


### Miscellaneous Chores

* add the Grafana panel plugin template ([b12d74e](https://github.com/evil8io/grafana-servicemap-panel/commit/b12d74e6833206213c864b6aab7cfb8c5c0df259))

## Changelog
