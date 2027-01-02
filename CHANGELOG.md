# Changelog

## [1.0.0-beta.26](https://github.com/tarik02/aperture/compare/v1.0.0-beta.25...v1.0.0-beta.26) (2027-01-02)


### Bug Fixes

* **runner:** show NVENC's frames without delay ([#403](https://github.com/tarik02/aperture/issues/403)) ([9ae32b8](https://github.com/tarik02/aperture/commit/9ae32b8e83e8a592e3cf9860ef2bbcb67c9c059d))

## [1.0.0-beta.25](https://github.com/tarik02/aperture/compare/v1.0.0-beta.24...v1.0.0-beta.25) (2027-01-01)


### Bug Fixes

* **runner:** report online in proxy-only Chromium and WebKit sessions ([#397](https://github.com/tarik02/aperture/issues/397)) ([e7d95db](https://github.com/tarik02/aperture/commit/e7d95db5226c9c7d98dc70fcd5a306306e4ee54f))
* **session:** scale the picture locally when watching from a phone or narrow window ([#399](https://github.com/tarik02/aperture/issues/399)) ([3ba6781](https://github.com/tarik02/aperture/commit/3ba67812f3b03dd40634c9b6c740b882aed7bcba))


### Performance Improvements

* **runner:** save idle memory by compiling redaction rules on first use ([#391](https://github.com/tarik02/aperture/issues/391)) ([e097b2c](https://github.com/tarik02/aperture/commit/e097b2cd84ee4034852c530420a4924e3ab47d4f))

## [1.0.0-beta.24](https://github.com/tarik02/aperture/compare/v1.0.0-beta.23...v1.0.0-beta.24) (2026-12-31)


### Bug Fixes

* **runner:** center click ripples on the cursor in scaled recordings ([#389](https://github.com/tarik02/aperture/issues/389)) ([cd0712b](https://github.com/tarik02/aperture/commit/cd0712be6346618570f5be136c42c1824bdd79a8))

## [1.0.0-beta.23](https://github.com/tarik02/aperture/compare/v1.0.0-beta.22...v1.0.0-beta.23) (2026-12-31)


### Features

* run Firefox and WebKitGTK sessions alongside Chromium ([#376](https://github.com/tarik02/aperture/issues/376)) ([9b9a3ef](https://github.com/tarik02/aperture/commit/9b9a3efc0b1004af8da1cb7e976294144d0e956e))
* run Firefox Developer Tools in the Workbench iframe alongside BiDi ([#378](https://github.com/tarik02/aperture/issues/378)) ([f906d12](https://github.com/tarik02/aperture/commit/f906d1229c6bcd693232239947290367e3ea915c))
* **session-client:** show and control a session without a web page ([#382](https://github.com/tarik02/aperture/issues/382)) ([8652ecb](https://github.com/tarik02/aperture/commit/8652ecb84bac12fabec6a2accd870ae67232f72f))
* share WebKit Web Inspector with MCP in the workbench ([#379](https://github.com/tarik02/aperture/issues/379)) ([9d55410](https://github.com/tarik02/aperture/commit/9d55410cc6790fe538806dfa7d8fb26e3087be00))


### Bug Fixes

* **runner:** honor desktop viewports narrower than Chromium windows ([#384](https://github.com/tarik02/aperture/issues/384)) ([349d19b](https://github.com/tarik02/aperture/commit/349d19bf6932e7bd2bc67fb29bb4e32fda017b1e))

## [1.0.0-beta.22](https://github.com/tarik02/aperture/compare/v1.0.0-beta.21...v1.0.0-beta.22) (2026-12-28)


### Features

* **console:** a sidebar with every workspace's sessions, their tabs, and what is kept at hand ([#360](https://github.com/tarik02/aperture/issues/360)) ([41c407f](https://github.com/tarik02/aperture/commit/41c407f3eea8015f33aa60b72c67cf80f7774a21))
* **control:** do background work in one control plane at a time ([#366](https://github.com/tarik02/aperture/issues/366)) ([b973be3](https://github.com/tarik02/aperture/commit/b973be3350a6cca7b7e2a2b6ac8422c487e6f27b))
* **control:** let any control plane go on with an MCP client's session ([#367](https://github.com/tarik02/aperture/issues/367)) ([72ef766](https://github.com/tarik02/aperture/commit/72ef766bf110056dd06a9e75f5b1ce427e9ef8a1))
* **mcp:** deliver live browser events to webhooks (SEP-3415) ([#362](https://github.com/tarik02/aperture/issues/362)) ([9b24a26](https://github.com/tarik02/aperture/commit/9b24a26d84d2bcb5e935f50a1b6873657dac7640))
* **mcp:** follow live browser events by poll or push (SEP-3415) ([#361](https://github.com/tarik02/aperture/issues/361)) ([9baccec](https://github.com/tarik02/aperture/commit/9baccec3f403a65864815c0b15c9d7e6cbdb7ffb))
* **runner:** open a tab as on a phone for whoever uses one, before its page is asked for ([#365](https://github.com/tarik02/aperture/issues/365)) ([2d2c6c0](https://github.com/tarik02/aperture/commit/2d2c6c080e8729856e94fe54c32974233de1ef99))
* **session:** let a client say that nobody looks at it ([#368](https://github.com/tarik02/aperture/issues/368)) ([6523d04](https://github.com/tarik02/aperture/commit/6523d0423e850b4f3a899476d8bcdb500b5a4d20))


### Bug Fixes

* **console:** go on when the browser says that it is offline ([#370](https://github.com/tarik02/aperture/issues/370)) ([32f4055](https://github.com/tarik02/aperture/commit/32f40553cab758a143ea89436bb2c048ad48de6c))
* **session:** rest only where the session knows of it, and say why a connection is paused ([#371](https://github.com/tarik02/aperture/issues/371)) ([23e7394](https://github.com/tarik02/aperture/commit/23e7394692630efa35060deef1e9d09a6b6cf441))

## [1.0.0-beta.21](https://github.com/tarik02/aperture/compare/v1.0.0-beta.20...v1.0.0-beta.21) (2026-12-22)


### Features

* **cli:** log in in the browser, and renew the token it gives ([#358](https://github.com/tarik02/aperture/issues/358)) ([125cc61](https://github.com/tarik02/aperture/commit/125cc612a2e1e62721f6f3a07885449d9714c3c5))
* **runner:** tabs an agent opens close by themselves once unused for a while ([#357](https://github.com/tarik02/aperture/issues/357)) ([fc0e8f3](https://github.com/tarik02/aperture/commit/fc0e8f3d16b4aa8362feca3df3f73cb3bfb2cc23))

## [1.0.0-beta.20](https://github.com/tarik02/aperture/compare/v1.0.0-beta.19...v1.0.0-beta.20) (2026-12-18)


### Features

* **console:** command palette with page actions and a search across sessions, snapshots, workspaces and accounts ([#350](https://github.com/tarik02/aperture/issues/350)) ([86079e7](https://github.com/tarik02/aperture/commit/86079e7f2e14f1e60ae9991fb329974fba91a1b1))
* **console:** copy an ID from the menus of sessions, workspaces, accounts, providers and tokens ([#349](https://github.com/tarik02/aperture/issues/349)) ([5b08b8a](https://github.com/tarik02/aperture/commit/5b08b8abdfb86d84a3ee105e9f6bdd4f5cd3e9ac))


### Bug Fixes

* **e2e:** a program that ended has ended once what it said is read ([#356](https://github.com/tarik02/aperture/issues/356)) ([2177762](https://github.com/tarik02/aperture/commit/2177762c6c20f72d54eb8f31b1c879a948a04425))
* **executor:** answer a session's previews from its runner while it runs, without waking it ([#353](https://github.com/tarik02/aperture/issues/353)) ([443db27](https://github.com/tarik02/aperture/commit/443db2797068e5712846fdf0a2110227c70c532e))
* **ui:** tell pointer enter and leave as the browser does, so the first hover after a page loads is seen ([#354](https://github.com/tarik02/aperture/issues/354)) ([cd30b2b](https://github.com/tarik02/aperture/commit/cd30b2b3db91d7331149c6368c2104b34c52fc9f))
* **workbench:** accept viewport file drops, add files multi-select and drag-to-page ([#347](https://github.com/tarik02/aperture/issues/347)) ([fdfcf40](https://github.com/tarik02/aperture/commit/fdfcf403cf29750e6ac98689709de9ebca026132))

## [1.0.0-beta.19](https://github.com/tarik02/aperture/compare/v1.0.0-beta.18...v1.0.0-beta.19) (2026-12-17)


### ⚠ BREAKING CHANGES

* **control:** answer in data and error envelopes, and call the API by operation ([#344](https://github.com/tarik02/aperture/issues/344))

### Features

* **console:** pick a snapshot to start a session from a menu, and let side sheets fill the window ([#343](https://github.com/tarik02/aperture/issues/343)) ([76e0e5c](https://github.com/tarik02/aperture/commit/76e0e5cfe6a06cc8dc93dca54c2b0a19b8c0d471))
* **control:** answer in data and error envelopes, and call the API by operation ([#344](https://github.com/tarik02/aperture/issues/344)) ([43fab10](https://github.com/tarik02/aperture/commit/43fab108eaf5dacd068544283c3b0aaef193d42f))
* **control:** serve the aperture skill over MCP's Skills extension ([#339](https://github.com/tarik02/aperture/issues/339)) ([2a7531d](https://github.com/tarik02/aperture/commit/2a7531d345650f20bf4e8b42259463930109c650))
* **gateway:** send a file link's upload over tus, resumably, with no login ([#340](https://github.com/tarik02/aperture/issues/340)) ([983f67d](https://github.com/tarik02/aperture/commit/983f67d236477141f1adaad23da021c05e830f83))


### Bug Fixes

* **console:** let the window shrink for an iPhone's keyboard ([#345](https://github.com/tarik02/aperture/issues/345)) ([f68686c](https://github.com/tarik02/aperture/commit/f68686c2ead112e7ccb182d5b902cda8ee63f8e5))
* **e2e:** read an eval's value apart from the note on a tab someone watches ([#346](https://github.com/tarik02/aperture/issues/346)) ([0c33816](https://github.com/tarik02/aperture/commit/0c338167906fe09e9a9f4bd2c0361801f2976e82))

## [1.0.0-beta.18](https://github.com/tarik02/aperture/compare/v1.0.0-beta.17...v1.0.0-beta.18) (2026-12-15)


### Features

* **runner:** mask secrets a page shows, and save a masked one by its sha ([#334](https://github.com/tarik02/aperture/issues/334)) ([ef0de4c](https://github.com/tarik02/aperture/commit/ef0de4c2d91a63d4f35d0039d9446a2ed679ccf1))
* **runner:** move secrets between a page and the session's files, untold ([#335](https://github.com/tarik02/aperture/issues/335)) ([8b5a68f](https://github.com/tarik02/aperture/commit/8b5a68f6ae70274c288e57ab9dffff660e793fdd))
* **runner:** tell an eval what it changed on a tab someone sees ([#338](https://github.com/tarik02/aperture/issues/338)) ([f15657d](https://github.com/tarik02/aperture/commit/f15657d22fd90c54da45e4c8c47c5873cb26491f))

## [1.0.0-beta.17](https://github.com/tarik02/aperture/compare/v1.0.0-beta.16...v1.0.0-beta.17) (2026-12-10)


### Bug Fixes

* **control:** reach sessions and snapshots only as their owner or a member, admins too ([#331](https://github.com/tarik02/aperture/issues/331)) ([1409ecb](https://github.com/tarik02/aperture/commit/1409ecb43f1bf8e08838572d68554c22c5b7ece8))

## [1.0.0-beta.16](https://github.com/tarik02/aperture/compare/v1.0.0-beta.15...v1.0.0-beta.16) (2026-12-10)


### Features

* **control:** browser settings, and chrome:// diagnostic pages ([#328](https://github.com/tarik02/aperture/issues/328)) ([0f21bfb](https://github.com/tarik02/aperture/commit/0f21bfb97c9fffca2eea1f1c3d65c903fa3962eb))


### Bug Fixes

* **gateway:** name the public address in CDP discovery behind a proxy ([#329](https://github.com/tarik02/aperture/issues/329)) ([eaca542](https://github.com/tarik02/aperture/commit/eaca54250d94581b08e23a158bd6ef6234d1294c))

## [1.0.0-beta.15](https://github.com/tarik02/aperture/compare/v1.0.0-beta.14...v1.0.0-beta.15) (2026-12-10)


### Bug Fixes

* **nix:** fetch git dependencies at build time, not evaluation ([#325](https://github.com/tarik02/aperture/issues/325)) ([5ebc8f8](https://github.com/tarik02/aperture/commit/5ebc8f8d6ee8abfa70ec6d8714d42352938ccb0e))

## [1.0.0-beta.14](https://github.com/tarik02/aperture/compare/v1.0.0-beta.13...v1.0.0-beta.14) (2026-12-10)


### Features

* **console:** open every level's settings in a dialog ([#321](https://github.com/tarik02/aperture/issues/321)) ([6718e08](https://github.com/tarik02/aperture/commit/6718e08f541ae9dfe566946475d900612ffa8a82))
* **console:** search snapshots to start a new session from ([#322](https://github.com/tarik02/aperture/issues/322)) ([31b18b3](https://github.com/tarik02/aperture/commit/31b18b36a31ee0b24bc295ae2c3fa15ff911df94))
* **runner:** delete downloaded files over HTTP and MCP ([#324](https://github.com/tarik02/aperture/issues/324)) ([2f0fdb8](https://github.com/tarik02/aperture/commit/2f0fdb83bbe71b494aefe62cbe86be14da6eda1f))


### Performance Improvements

* **session:** speed up tab switching ([#320](https://github.com/tarik02/aperture/issues/320)) ([aa03998](https://github.com/tarik02/aperture/commit/aa03998b6c7819cc3aede8399fd1ea6303aac59c))

## [1.0.0-beta.13](https://github.com/tarik02/aperture/compare/v1.0.0-beta.12...v1.0.0-beta.13) (2026-12-09)


### Bug Fixes

* **e2e:** flush breaking download headers before closing ([#318](https://github.com/tarik02/aperture/issues/318)) ([498717d](https://github.com/tarik02/aperture/commit/498717d1da1fd57ba8923b2654cb0751532f656b))
* **runner:** offer an advertised address for WebRTC behind a NAT ([#316](https://github.com/tarik02/aperture/issues/316)) ([1881f23](https://github.com/tarik02/aperture/commit/1881f23324172b3f07cdd430666e8eef4c38bc91))
* **session:** stop stale clients from hijacking viewports and fix page-mode toasts ([#319](https://github.com/tarik02/aperture/issues/319)) ([532d90e](https://github.com/tarik02/aperture/commit/532d90edcdc2b603eedd678327e365792ee67b47))

## [1.0.0-beta.12](https://github.com/tarik02/aperture/compare/v1.0.0-beta.11...v1.0.0-beta.12) (2026-12-04)


### Features

* **workbench:** handle browser keyboard shortcuts ([#310](https://github.com/tarik02/aperture/issues/310)) ([3249b81](https://github.com/tarik02/aperture/commit/3249b8125724f393e90e8685ad4731d604b58651))
* **workbench:** restore DevTools as a session feature ([#313](https://github.com/tarik02/aperture/issues/313)) ([4853072](https://github.com/tarik02/aperture/commit/48530720383e2ea2c4f7c0e871bc052a05ee59cb))


### Bug Fixes

* **console:** reduce polling while a session is open ([#311](https://github.com/tarik02/aperture/issues/311)) ([2b9b5bf](https://github.com/tarik02/aperture/commit/2b9b5bf43a544a84f2e53abcc422f02091f170f1))
* **workbench:** restore keyboard focus and Command shortcuts ([#314](https://github.com/tarik02/aperture/issues/314)) ([6bb341c](https://github.com/tarik02/aperture/commit/6bb341c85a875b940f85a73a77c7dd68eca2f0aa))

## [1.0.0-beta.11](https://github.com/tarik02/aperture/compare/v1.0.0-beta.10...v1.0.0-beta.11) (2026-12-04)


### Features

* **recording:** capture a separate cursor track and show live automation ([#307](https://github.com/tarik02/aperture/issues/307)) ([b5c6fd9](https://github.com/tarik02/aperture/commit/b5c6fd9a7f200035d61598656ca32982508cff6d))


### Bug Fixes

* **ci:** publish a release on its pull request's checks of the same tree ([#303](https://github.com/tarik02/aperture/issues/303)) ([90e901b](https://github.com/tarik02/aperture/commit/90e901b3259fdf0c129aad746c543a45e56ae359))
* **console:** stop PWA launches from serving stale cached pages ([#304](https://github.com/tarik02/aperture/issues/304)) ([0c66e02](https://github.com/tarik02/aperture/commit/0c66e023c5dcf439c8718888f91ee7a0752a787d))
* **workbench:** prioritize "Give the file" when selected and fix file/image paste and drag-and-drop ([#306](https://github.com/tarik02/aperture/issues/306)) ([d625ea8](https://github.com/tarik02/aperture/commit/d625ea8ee7727038e6126680b481a9595ad28058))

## [1.0.0-beta.10](https://github.com/tarik02/aperture/compare/v1.0.0-beta.9...v1.0.0-beta.10) (2026-12-02)


### Features

* **session:** fingers on a phone go into the page as a touchscreen's ([#298](https://github.com/tarik02/aperture/issues/298)) ([30e1d59](https://github.com/tarik02/aperture/commit/30e1d59bf72b09deb4d7de72f51bbf6ef24a1b90))
* **tabs:** server-side tab order, tab bar scroll refactor, and drag-and-drop ([#299](https://github.com/tarik02/aperture/issues/299)) ([e0b3700](https://github.com/tarik02/aperture/commit/e0b3700088746388517122a606f75c8c5c38f3ec))
* **workbench:** phone keyboard for page fields, swipe tabs closed, picture under the home indicator ([#296](https://github.com/tarik02/aperture/issues/296)) ([e467608](https://github.com/tarik02/aperture/commit/e46760823944ae19085830e7e44de43f54939741))


### Bug Fixes

* **console:** reload loads the deployed build, not the page kept from before ([#300](https://github.com/tarik02/aperture/issues/300)) ([9a21a2d](https://github.com/tarik02/aperture/commit/9a21a2df150c4809361262477c133bb3d01393c8))
* settle the e2e checks that fail on master and now and then ([#302](https://github.com/tarik02/aperture/issues/302)) ([bb0e572](https://github.com/tarik02/aperture/commit/bb0e572c76534a86bf99703b9d0243067c12228e))

## [1.0.0-beta.9](https://github.com/tarik02/aperture/compare/v1.0.0-beta.8...v1.0.0-beta.9) (2026-12-01)


### Features

* **cli:** draw sessions on the GPU with `aperture run --gpu` ([#289](https://github.com/tarik02/aperture/issues/289)) ([a192363](https://github.com/tarik02/aperture/commit/a192363a2d6953a5d418b9d048ee040329013a35))
* **console:** star sessions to keep them on top of the list, ordered by dragging ([#294](https://github.com/tarik02/aperture/issues/294)) ([8fa1e69](https://github.com/tarik02/aperture/commit/8fa1e69a0b67bbd2bc1e4c9865d22bcfc787cb49))


### Bug Fixes

* **workbench:** confirm removing an upload, leave Caps Lock out of the session ([#292](https://github.com/tarik02/aperture/issues/292)) ([6564b08](https://github.com/tarik02/aperture/commit/6564b08b89331e7fbed5997be7b4ace3d4f9a5ef))

## [1.0.0-beta.8](https://github.com/tarik02/aperture/compare/v1.0.0-beta.7...v1.0.0-beta.8) (2026-11-30)


### Features

* **automation:** adaptive typing and smoother paced input, visible-only wait_for text, recording edit fixes ([#290](https://github.com/tarik02/aperture/issues/290)) ([cd4aa04](https://github.com/tarik02/aperture/commit/cd4aa04396157b2dcfd2b70f8cd4ea23418bb9df))
* **automation:** give tabs a size of their own that watchers keep ([#286](https://github.com/tarik02/aperture/issues/286)) ([4b0fa30](https://github.com/tarik02/aperture/commit/4b0fa309a25712edd422393119a9ccbaf76c79e4))
* **console:** list snapshots as cards with search, filters and update from session ([#284](https://github.com/tarik02/aperture/issues/284)) ([876aab8](https://github.com/tarik02/aperture/commit/876aab8669631b515712e1a714d8b59b19cd6fbd))
* **recording:** marks, speed and discard, and idle by actions ([#287](https://github.com/tarik02/aperture/issues/287)) ([e562ce6](https://github.com/tarik02/aperture/commit/e562ce6ac6d6c0a950957c64b0519ba75c148a2e))
* **session:** open tabs in windows of their own from the start ([#291](https://github.com/tarik02/aperture/issues/291)) ([a82d089](https://github.com/tarik02/aperture/commit/a82d0898a7edaf98ed94dc2fde956b4912d6920e))


### Bug Fixes

* **automation:** steady input pacing, release held keys, frames in wait_for and snapshot, scroll clear of overlays ([#288](https://github.com/tarik02/aperture/issues/288)) ([636402e](https://github.com/tarik02/aperture/commit/636402e5401adc40a58c2da085e4d923c0a00d27))

## [1.0.0-beta.7](https://github.com/tarik02/aperture/compare/v1.0.0-beta.6...v1.0.0-beta.7) (2026-11-30)


### Features

* add `aperture upload` command for resumable tus 1.0 uploads ([#280](https://github.com/tarik02/aperture/issues/280)) ([4f1553c](https://github.com/tarik02/aperture/commit/4f1553caa18ee8d9b73315fdd25adeccb70648da))
* an `aperture` command that attaches tunnels and runs a session here ([#262](https://github.com/tarik02/aperture/issues/262)) ([0413431](https://github.com/tarik02/aperture/commit/04134311dccba96d0d3f1b2f2038722f8d3606d0))
* let automation answer a page's file chooser with uploads of any size ([#275](https://github.com/tarik02/aperture/issues/275)) ([efc262d](https://github.com/tarik02/aperture/commit/efc262daf55f764d78aa8421820de9ea5a7edbb2))


### Bug Fixes

* enforce setting ceilings, caller expiry, and session state rollback ([#274](https://github.com/tarik02/aperture/issues/274)) ([a98c9c7](https://github.com/tarik02/aperture/commit/a98c9c7035fe14b8af248ae604cc2b807f47bcd9))
* give sessions their menu in the tabs view ([#270](https://github.com/tarik02/aperture/issues/270)) ([07eb825](https://github.com/tarik02/aperture/commit/07eb825b2672887db8f26e0352ea09ebf2d4c12f))
* resolve runtime shutdown, upload, webrtc, and ui bugs ([#277](https://github.com/tarik02/aperture/issues/277)) ([6620848](https://github.com/tarik02/aperture/commit/6620848ceafcf3945d1333f621921b44a0c87e59))
* stabilize console not-answering notice and deploy-watch e2e check ([#282](https://github.com/tarik02/aperture/issues/282)) ([9b28e6f](https://github.com/tarik02/aperture/commit/9b28e6ff3840bf4cb2d867d960b7046f43adc926))


### Performance Improvements

* speed up e2e and control test suites ([#276](https://github.com/tarik02/aperture/issues/276)) ([5bd6369](https://github.com/tarik02/aperture/commit/5bd6369ac17cb7eabd24a8b6b0bd2982604e51b2))

## [1.0.0-beta.6](https://github.com/tarik02/aperture/compare/v1.0.0-beta.5...v1.0.0-beta.6) (2026-11-28)


### Bug Fixes

* keep suspended sessions and their tabs in place on the sessions page ([#267](https://github.com/tarik02/aperture/issues/267)) ([ff0b70f](https://github.com/tarik02/aperture/commit/ff0b70ffa865bb035bbe3f8b916a5a9c2dd6dfd7))
* take a key that is down already as still down, not pressed once more ([#268](https://github.com/tarik02/aperture/issues/268)) ([1ef05d1](https://github.com/tarik02/aperture/commit/1ef05d1fa440fee6702d218f12adb703b677cc54))

## [1.0.0-beta.5](https://github.com/tarik02/aperture/compare/v1.0.0-beta.4...v1.0.0-beta.5) (2026-11-28)


### Features

* resumable uploads up to a size an admin sets, refused early past it ([#265](https://github.com/tarik02/aperture/issues/265)) ([65e8935](https://github.com/tarik02/aperture/commit/65e8935efa3a743ae3efdd4c31ce5014f2145bbf))


### Bug Fixes

* let go of keys a client holds when their release never comes ([#264](https://github.com/tarik02/aperture/issues/264)) ([54c7312](https://github.com/tarik02/aperture/commit/54c7312078e23b0ef147013d94ba770ff477f803))

## [1.0.0-beta.4](https://github.com/tarik02/aperture/compare/v1.0.0-beta.3...v1.0.0-beta.4) (2026-11-27)


### Bug Fixes

* keep the number typed when a setting's unit changes ([#258](https://github.com/tarik02/aperture/issues/258)) ([4100dba](https://github.com/tarik02/aperture/commit/4100dbaa2421100463ff650bd53eef844a8ad3a4))
* no "new version" toast while the build is the same ([#260](https://github.com/tarik02/aperture/issues/260)) ([468364a](https://github.com/tarik02/aperture/commit/468364ab169b98861b6120bb18558effb2af510f))
* wake a session that sat idle when it is opened ([#261](https://github.com/tarik02/aperture/issues/261)) ([8ac1d88](https://github.com/tarik02/aperture/commit/8ac1d888524cc9450b9f528a68b9c10465c6a458))

## [1.0.0-beta.3](https://github.com/tarik02/aperture/compare/v1.0.0-beta.2...v1.0.0-beta.3) (2026-11-26)


### Features

* serve Prometheus metrics from the control plane and each node ([#252](https://github.com/tarik02/aperture/issues/252)) ([ca16ea0](https://github.com/tarik02/aperture/commit/ca16ea0c014f4c2e38f75eb26a94ee7332091b41))
* settings at four levels: lifecycle, quotas, data policy, edited in place ([#248](https://github.com/tarik02/aperture/issues/248)) ([884ca19](https://github.com/tarik02/aperture/commit/884ca19769a50b6c1b29b0d29bdd680571d164f9))
* share a session for nobody named, or one tab of it alone, and let whoever opens the link in at once ([#255](https://github.com/tarik02/aperture/issues/255)) ([d583b72](https://github.com/tarik02/aperture/commit/d583b7237617c6f76e3ad0505026f9546a37c002))
* show a session's tabs in the console, and open it on the tab watched last ([#247](https://github.com/tarik02/aperture/issues/247)) ([5c615c5](https://github.com/tarik02/aperture/commit/5c615c5054ed9b1f523b36b4f9510ed9d0ee8dd5))


### Bug Fixes

* keep a node's running sessions over a stop of its unit, and stop the runners left without their state ([#249](https://github.com/tarik02/aperture/issues/249)) ([12c3146](https://github.com/tarik02/aperture/commit/12c314652e111a0912f7fc6f162d0bc769be2d81))
* let a password manager fill the two-factor code ([#257](https://github.com/tarik02/aperture/issues/257)) ([c9e1f50](https://github.com/tarik02/aperture/commit/c9e1f5040fe92f6afb85dc1a582fe21306509709))
* show the page menu for a right click in a frame of another site ([#244](https://github.com/tarik02/aperture/issues/244)) ([94b599d](https://github.com/tarik02/aperture/commit/94b599d32d4b6c4c2cf3574b6eb1e776bd14dc9f))

## [1.0.0-beta.2](https://github.com/tarik02/aperture/compare/v1.0.0-beta.1...v1.0.0-beta.2) (2026-11-25)


### Features

* **console:** show the running version, and give tables a border whose shadows do not slide in ([#234](https://github.com/tarik02/aperture/issues/234)) ([59d41af](https://github.com/tarik02/aperture/commit/59d41afe44de7f3eeeb5b7fe9a727f9f25003764))
* let an admin read a workspace they are not in, and act there once they join it ([#241](https://github.com/tarik02/aperture/issues/241)) ([64beaa3](https://github.com/tarik02/aperture/commit/64beaa310e33e710bde897e76b8bc3fe8b364b23))
* **migrate:** keep v1's API tokens, passwords and second factors working ([#236](https://github.com/tarik02/aperture/issues/236)) ([dfc150d](https://github.com/tarik02/aperture/commit/dfc150d7aff519b95107fa432692700e3bf51a19))
* say the commit a build was made from beside its version: between releases every build from the tree has the last release's version, and nobody could tell which commit a deployment runs ([#240](https://github.com/tarik02/aperture/issues/240)) ([2f59111](https://github.com/tarik02/aperture/commit/2f5911178f67e7ca4534cd0c88699ffe4ff60b01))


### Bug Fixes

* **console:** resume a session that rests when it is opened, connect once it runs again, and keep a card's picture until the next has come ([#231](https://github.com/tarik02/aperture/issues/231)) ([c68ff11](https://github.com/tarik02/aperture/commit/c68ff1114f28ec9425bf598efc1ac91928fb1287))
* **control:** list a session's tools on the MCP server before any session runs ([#235](https://github.com/tarik02/aperture/issues/235)) ([82ae372](https://github.com/tarik02/aperture/commit/82ae372999aeee699ef74ed51655a6cced93ef4b))
* **deploy:** what a compose deployment under podman stumbled on ([#230](https://github.com/tarik02/aperture/issues/230)) ([dd8c932](https://github.com/tarik02/aperture/commit/dd8c9329d3a18349376fb6c51a9099b4b54545d4))
* keep typing in an edit that cuts what is idle: a call counts only where it starts since a click's wait for a held tab was kept, and a typed letter changes too few pixels to count, so typing a field showed its first letters and then the whole text at once; each key and typed character now goes into the journal, as the pointer's moves and presses do, and the edit counts them ([#242](https://github.com/tarik02/aperture/issues/242)) ([4b73645](https://github.com/tarik02/aperture/commit/4b73645434a5e645a97d4565014732819c9c6198))
* let the session's extension take over in a profile an earlier build's ran in ([#243](https://github.com/tarik02/aperture/issues/243)) ([9d95144](https://github.com/tarik02/aperture/commit/9d95144a0efebc6624f42e071effdc92e376724e))
* **migrate:** make each system administrator of v1 an admin of every shared workspace ([#239](https://github.com/tarik02/aperture/issues/239)) ([39159f8](https://github.com/tarik02/aperture/commit/39159f8fb64b7f6a1f765b78a17340f15deb69c3))
* **recording:** have a travel that waited for its tab still travel, keep a caption for as long as it shows, and cut a call's wait ([#238](https://github.com/tarik02/aperture/issues/238)) ([a2f0ff4](https://github.com/tarik02/aperture/commit/a2f0ff44cf5e1fa43ec600e5c30305882949f298))
* send a tab's picture first at its new size, and keep a picture of another shape in its tab's place ([#232](https://github.com/tarik02/aperture/issues/232)) ([86bc786](https://github.com/tarik02/aperture/commit/86bc786e8ff7536cf0aca253f9cda354ec630a5e))
* what made the control plane's checks fail on master ([#237](https://github.com/tarik02/aperture/issues/237)) ([78cceab](https://github.com/tarik02/aperture/commit/78cceab009e74acdd6b9d2226b5e2e0d92bd0cd0))

## 1.0.0-beta.1 (2026-11-24)


### Features

* a documentation site for v2 ([#221](https://github.com/tarik02/aperture/issues/221)) ([2ddf027](https://github.com/tarik02/aperture/commit/2ddf027fe0364ecd1d2f0f919e6cbf024a9b08f5))
* aperture v2, the session runner and executor in Rust ([#217](https://github.com/tarik02/aperture/issues/217)) ([0840215](https://github.com/tarik02/aperture/commit/08402157055a65d07489d4ecc28252139373205b))
* choose how a recording is cut when it stops, and cut it again ([#224](https://github.com/tarik02/aperture/issues/224)) ([a9b372c](https://github.com/tarik02/aperture/commit/a9b372c31b2af4b2170b1014771f65068e3c76fd))
* **console:** group what a client asks for, and pick what it is limited to in one place ([#222](https://github.com/tarik02/aperture/issues/222)) ([6c19cc5](https://github.com/tarik02/aperture/commit/6c19cc53471e731b8f6900935cd718ca29421cff))
* deploy with docker compose ([#219](https://github.com/tarik02/aperture/issues/219)) ([8763552](https://github.com/tarik02/aperture/commit/87635522cd0024bef33bf93beb10b2b92d8db8a3))
* make the first admin from a logged link, and delete nothing from the database ([#220](https://github.com/tarik02/aperture/issues/220)) ([d22ea4d](https://github.com/tarik02/aperture/commit/d22ea4d4437fe089e9fd6ad5d64095940fe04617))
* the companion extension, on v2 ([#225](https://github.com/tarik02/aperture/issues/225)) ([e9ed26e](https://github.com/tarik02/aperture/commit/e9ed26eebaf298bc0263401b63b302ea0199d4b2))


### Bug Fixes

* **console:** say that Aperture is not answering, and ask it again with a pause ([#226](https://github.com/tarik02/aperture/issues/226)) ([86df3ff](https://github.com/tarik02/aperture/commit/86df3ffe328b9d2876719988d50c6ea2a8cd0228))
* what made five checks that drive a browser fail now and then ([#229](https://github.com/tarik02/aperture/issues/229)) ([236a188](https://github.com/tarik02/aperture/commit/236a1884339d94b1820474a8010ee87e36d1af56))
