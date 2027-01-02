# Configuration

Every program takes its settings from its environment. The NixOS modules set the variables below from their options; an option's `environment` attribute set passes any variable that has no option of its own.

- [Control plane](#control-plane)
- [Settings](#settings)
- [Sign-in providers](#sign-in-providers)
- [Node](#node)
- [Session features](#session-features)
- [Proxy](#proxy)
- [Keys](#keys)
- [Metrics](monitoring.md)
- [Origins: CORS and embedding](#origins-cors-and-embedding)

## Control plane

`aperture-control`. Options are of `services.aperture.control`. Durations are written as `30 seconds`, `10 minutes`, `90 days`.

| Variable | Module option | Type | Default | |
|---|---|---|---|---|
| `APERTURE_CONTROL_DATABASE_URL` | `database.url` | string | module: a local socket, `postgres://aperture-control@localhost/aperture-control?host=/run/postgresql`; required without the module | The PostgreSQL database. A password in the option ends up in the Nix store: prefer a socket. The control plane turns on the `pg_trgm` extension in it, which searches by name: its user has to own the database, or the extension has to be on already |
| | `database.createLocally` | bool | `true` | Run PostgreSQL on this machine, with a database of the control plane's own |
| `APERTURE_CONTROL_LISTEN_HOST` | `listenHost` | string | `127.0.0.1` | The address it listens on. The proxy stands before it for anyone outside |
| `APERTURE_CONTROL_LISTEN_PORT` | `listenPort` | port | `7800` | |
| `APERTURE_CONTROL_PUBLIC_URL` | `publicUrl` | string | none | Where people reach it, such as `https://aperture.example.com`. Signing in takes requests from pages of that origin alone, and the links it hands out start with it, the one it logs for [the first admin](install.md#first-sign-in) among them. Without it the origin is whatever a request says it came to |
| `APERTURE_CONTROL_INTERNAL_URL` | `internalUrl` | string | `http://<listen host>:<listen port>` | Where the proxy reaches it, when that is not the address it listens on |
| `APERTURE_CONTROL_TRUSTED_PROXIES` | `environment` | list, comma-separated | `127.0.0.0/8,::1` | The proxies whose `X-Forwarded-For` is believed: addresses and ranges such as `10.0.0.0/8` or `fd00::/8`. A request from anywhere else came from where its connection did. One that is misspelt stops the program from starting |
| `APERTURE_CONTROL_MASTER_KEY` | `masterKeyFile` | path | module: `<keys>/master.key`; required | A file with at least 32 bytes nobody guesses. Stays the same for as long as what was sealed with it is to be read |
| `APERTURE_CONTROL_TICKET_KEY` | `ticketKeyFile` | path | module: `<keys>/ticket.pem`; required | The Ed25519 private key tickets are signed with: PKCS#8, PEM |
| `APERTURE_CONTROL_BOOTSTRAP_TOKEN_FILE` | `bootstrapTokenFile` | path | module: `<keys>/bootstrap-token` | A file with the bootstrap token, which does what an admin does, for what sets a deployment up by itself: the first admin needs none. This or the next one is required |
| `APERTURE_CONTROL_BOOTSTRAP_TOKEN` | `environment` | string | none | The bootstrap token itself, where no file holds it |
| `APERTURE_CONTROL_PROXY_TOKEN_FILE` | `proxyTokenFile` | path or none | module: `<keys>/proxy-token`; none | A file with the token the proxy reads its routes with. Without one only an admin's token reads them |
| `APERTURE_CONTROL_REGISTRATION_TOKEN_FILE` | `registrationTokenFile` | path or none | module: `<keys>/registration-token`; none | A file with a registration token that is good without an admin making it |
| `APERTURE_CONTROL_TICKET_LIFETIME` | `environment` | duration | `10 minutes` | How long a ticket is good for. A session socket opened with one stays open after |
| `APERTURE_CONTROL_NODE_SILENT_AFTER` | `environment` | duration | `30 seconds` | How long a node may send no keepalive before it gets no new sessions. Nodes are asked to send one every third of it |
| `APERTURE_CONTROL_EVENTS_KEEP` | `eventsKeep` | duration | `90 days` | How long an event is kept before it is forgotten |
| `APERTURE_CONTROL_MCP_WEBHOOKS` | `environment` | comma-separated `https://host/path=IPv4` pairs | disabled | Exact HTTPS callback addresses for [live browser events](using.md#live-browser-events), each pinned to an IPv4 address. Use canonical URLs without credentials, query or fragment. All entries for a hostname must use the same address. As with trusted proxies, an invalid entry prevents startup. Redirects are not followed. Several control planes on one database are given the same list. |
| `APERTURE_CONTROL_RATE_LIMIT` | `environment` | bool | `true` | Whether signing in is held to so many tries a while from one address |
| `APERTURE_CONTROL_METRICS_LISTEN` | `metrics.enable`, `metrics.listen` | `host:port`, `[host]:port` or none | module: `127.0.0.1:9465`; none | Where [Prometheus metrics](monitoring.md) are served, at `/metrics`, to anyone who reaches them. None without it |
| `APERTURE_CONTROL_CONSOLE_DIR` | set by the package | path | the console the package was built with | A directory with the console's files, served beside the API. Unset, no console is served |

`<keys>` is `services.aperture.keys.directory`, `/var/lib/aperture-keys` by default. `listenHost`, `listenPort`, `package` and `environment` are the remaining options.

## Settings

What sessions are held to is said at five levels, from the widest: the **instance**, a **workspace**, a **user** wherever they are, a user as a **member** of one workspace, and a **session**. A session has what the nearest level that says a value says; where none does, what the control plane's environment says, and otherwise the default below. A session of no workspace skips the workspace and member levels, and a user's settings hold for every session they make, in a workspace or of their own.

An admin says a user's settings and a workspace's admin a member's, values and bounds; the user says their own values at both, inside those bounds, which they neither change nor clear. A bound a user set on themselves would hold nobody but them, who could lift it again. Bounds an admin says at a workspace, a member or a session are the admins' alone: the workspace's admins say the value inside them, and neither change nor clear them, as a user does with theirs. The quotas (`maxPinnedSessions`, `sessionsPerUser`, `runningSessions`, `sessionMemory` and `sessionCpus`) only narrow below the instance: a level's value is at most what the levels above make of it, and no limit is refused under a number, as `SettingOutOfBounds` naming the level that holds it. A quota an admin says of a user or a member is the most they have: they lower their own, and raise it again as far as that. Of `sessionMemory` and `sessionCpus`, where neither the instance nor the environment says a value, what each node has of its own is the most: a level below says less, which the node holds its sessions to, and no limit is refused; a value past the node's own is held to the node's, and the setting is told with `perNode`.

A level says a value, which the levels below it may say otherwise, and bounds they may not cross: `min` and `max` for a time or a count, `allowed` for a choice. A lock is a bound of both ends alike. Choices a level allows that leave none of those allowed above, as a lock above said after them, hold as those above. A value or a bound that crosses a bound above is refused as `SettingOutOfBounds`, which names the level that sets it. A value said before a level above narrowed its bounds is held to them: the bound is what the session has, and is told as coming from that level. So is a bound said before: a level's `max` below the `min` above, or its `min` past the `max` above, holds as that bound above. Times are in seconds over the API, and `null` is never, or no limit.

A bound alone never turns deleting on. Where no level says a value of `deleteSuspendedAfter`, `maxSessionAge` or `recordingRetention`, and the environment does not either, it stays never under any `min` and `max`, a lock among them: the bounds hold the value some level says, once one does. A `max` of `suspendIdleAfter` holds where nothing says a value: the session sits idle that long at most.

| Level | Says it | Reads it |
|---|---|---|
| Instance | an admin: the console's **Settings**, `PUT /api/control/settings/<key>` | anyone signed in |
| Workspace | an admin of the workspace, or an admin: **Workspaces › Settings**, `PUT /api/control/workspaces/<id>/settings/<key>` | its members, and admins |
| User | an admin: **People › Settings**, `PUT /api/control/accounts/<id>/settings/<key>`; the user, their values: **Account › Settings**, `PUT /api/control/account/settings/<key>` | the user, and admins |
| Member | an admin of the workspace, or an admin: **Workspaces › Members › Settings**, `PUT /api/control/workspaces/<id>/members/<accountId>/settings/<key>`; the member, their values: **Account › Settings** with the workspace selected, `PUT /api/control/account/settings/<key>?workspaceId=<id>` | the member, and the admins of it |
| Session | whoever made it, or an admin of its workspace: the session's **Settings**, `PUT /api/control/sessions/<id>/settings/<key>` | whoever sees the session; what comes from its maker's user or member level as from `owner`, with none of those levels' bounds, to whoever does not read them |

Each is told with what it comes to and where that comes from: the console shows `1 hour · from workspace, locked`, the API and the MCP tools `settings.get`, `settings.set` and `settings.clear` say it as `effective`. The instance's are changed through the API and the console alone.

| Setting | Levels | Variable | Default | |
|---|---|---|---|---|
| `suspendIdleAfter` | all | `APERTURE_CONTROL_SUSPEND_IDLE_AFTER` | each node's own | How long nobody may use a session before its node suspends it. Where nothing says it, a node holds its sessions to its own [`APERTURE_SUSPEND_IDLE_AFTER`](#limits). The control plane passes what it comes to to the session's node when the session is made, and again within a minute of any change |
| `tabAutoCloseAfter` | all | `APERTURE_CONTROL_TAB_AUTO_CLOSE_AFTER` | 15 minutes | How long a tab a session's automation opens may sit unused before it closes by itself, unless the automation asks for another time. Whatever is done in the tab starts the time again; it stands while a person watches or holds the tab, and while the session is suspended. Holds where the session runs within a minute of a change, for the tabs opened from then on |
| `tabAutoCloseMax` | all | `APERTURE_CONTROL_TAB_AUTO_CLOSE_MAX` | no limit | The longest a session's automation may ask a tab it opens to sit unused. It is given this where it asks for longer, or for never, and is told so. People who give a tab a time are not held to it |
| `pinnedStayAwake` | instance, workspace, user, member | `APERTURE_CONTROL_PINNED_STAY_AWAKE` | `false` | Whether a pinned session is kept from being suspended for sitting idle. A `max` of `suspendIdleAfter` holds over it: a pinned session sits idle that long at most, and its settings say so |
| `deleteSuspendedAfter` | all | `APERTURE_CONTROL_DELETE_SUSPENDED_AFTER` | never | How long a session may stay suspended before it is deleted, profile, files and all |
| `maxSessionAge` | all | `APERTURE_CONTROL_MAX_SESSION_AGE` | never | How long after it was made a session is deleted |
| `purgeDeletedAfter` | instance | `APERTURE_CONTROL_PURGE_DELETED_AFTER` | never | How long what was [marked deleted](install.md#where-data-lives) is kept before it is removed for good: the records of sessions and their share links, snapshots, API tokens, grants, memberships, workspaces nothing names any more, and registration tokens no node names. Accounts, nodes, apps and sign-in providers stay marked |
| `pinning` | instance, workspace | `APERTURE_CONTROL_PINNING` | `admins` | Who pins a session: `anyone` who acts on it, the `admins` of its workspace (the owner, of a session of no workspace), or `nobody` |
| `maxPinnedSessions` | instance, workspace, user, member | `APERTURE_CONTROL_MAX_PINNED_SESSIONS` | no limit | How many sessions of a workspace, or of a user's own, are pinned at most; said of a user or a member, how many of theirs in the workspace, besides the workspace's own. One more is refused as `QuotaExceeded` |
| `sessionsPerUser` | instance, workspace, user, member | `APERTURE_CONTROL_SESSIONS_PER_USER` | no limit | How many sessions one user has in a workspace, or of their own, at most |
| `sessionsPerWorkspace` | instance, workspace | `APERTURE_CONTROL_SESSIONS_PER_WORKSPACE` | no limit | How many sessions a workspace has at most |
| `runningSessions` | instance, workspace, user, member | `APERTURE_CONTROL_RUNNING_SESSIONS` | no limit | How many sessions of a workspace, or of a user's own, are asked to run at once at most; said of a user or a member, how many of theirs in the workspace, besides the workspace's own: creating one that runs and resuming one are refused past it. One its node suspended for sitting idle is counted, as its node resumes it whenever someone reaches it; one its node lost, or that failed, is not, and resuming it is counted |
| `sessionMemory` | all | `APERTURE_CONTROL_SESSION_MEMORY` | each node's own | The memory a session may use, in bytes; a variable takes `512M` or `4G`. Held only on a node that runs sessions as [scopes](#limits); another's sessions are held to nothing |
| `clipboard` | all | `APERTURE_CONTROL_CLIPBOARD` | `rw` | What is copied passes between a session and its clients both ways (`rw`), only out of the session to them (`ro`), or not at all (`off`) |
| `uploads` | all | `APERTURE_CONTROL_UPLOADS` | `true` | Whether files are put into a session |
| `uploadMaxSize` | all | `APERTURE_CONTROL_UPLOAD_MAX_SIZE` | `1G` | The largest file put into a session, in bytes; a variable takes `512M` or `16G`, and `none` for any size. Its node refuses a larger one as `413` before it takes a byte of it, and the console before it sends it. A change holds at once for a session that runs. Not a quota: a session says more for itself, as far as the bounds above let it; an admin who would hold people to a size says it as a bound |
| `downloads` | all | `APERTURE_CONTROL_DOWNLOADS` | `true` | Whether a session's browser downloads files, and they are read out of it |
| `recording` | all | `APERTURE_CONTROL_RECORDING` | `true` | Whether a session's tabs are recorded and screenshots taken. What was recorded before is still read |
| `recordingRetention` | all | `APERTURE_CONTROL_RECORDING_RETENTION` | kept for good | How long a session's recordings and screenshots are kept: its node removes each whole, all its files together, once the newest of them was last changed longer ago, looking at the sessions at rest every ten minutes, or as its [`APERTURE_RECORDINGS_CHECK`](#limits) says. A session that runs keeps all of its until it is next suspended, by someone or for sitting idle; one that was still recorded or edited when it stopped stays |
| `overlayScrollbars` | all | `APERTURE_CONTROL_OVERLAY_SCROLLBARS` | `false` | Whether scrollbars are drawn over the page and take none of its width. As the other browser settings, a session's browser takes it when it next starts |
| `smoothScrolling` | all | `APERTURE_CONTROL_SMOOTH_SCROLLING` | `true` | Whether a page scrolls with an animation; off, it scrolls at once, which screenshots and automation catch at rest |
| `reducedMotion` | all | `APERTURE_CONTROL_REDUCED_MOTION` | `false` | Whether pages are told their user prefers reduced motion |
| `autoplay` | all | `APERTURE_CONTROL_AUTOPLAY` | `false` | Whether media plays without a gesture of the user first |
| `webSecurity` | all | `APERTURE_CONTROL_WEB_SECURITY` | `true` | Whether pages are held to the same-origin policy. Off, any page reads what any site answers with the session's cookies, so a page opened in a session signed in somewhere reads what is there. It weakens nothing of the node: the sandbox and egress hold as before. An admin who would keep it on says `allowed: [true]` |
| `shareLinkMaxLifetime` | all | `APERTURE_CONTROL_SHARE_LINK_MAX_LIFETIME` | no limit | How long a share link into a session is good for at most. A longer one, or one that never runs out, is refused as `SettingOutOfBounds` |
| `apiTokenMaxLifetime` | instance, user | `APERTURE_CONTROL_API_TOKEN_MAX_LIFETIME` | no limit | How long an API token is good for at most, as `shareLinkMaxLifetime` is for links. Tokens brought from v1 keep what they had |
| `sessionCpus` | all | `APERTURE_CONTROL_SESSION_CPUS` | each node's own | The processors' worth of time a session may use, such as `1.5`. As `sessionMemory`, on a node that runs sessions as scopes |

A variable takes a time as `30 minutes` or `7 days`, `never` for never, and `none` for no limit; one that says nothing the setting takes stops the program from starting. A level of the instance kept in the database says otherwise than the variable.

A session past a quota is refused as `QuotaExceeded`, which names what was counted, the most there may be, and the level that says so. Quotas count records: of those asked to run, a session that its node lost or that failed is not counted, and one its node lost is deleted though it is on no node. Requests at once are counted one after the other, each with what it writes, so that together they get no further past a quota than one would. What a session may use is passed to its node when it is made, and again within a minute of a change; its node holds it to that from when its browser next starts. Disk is not limited: a node does not tell what a session's files take without walking them.

What the clipboard, uploads, downloads and recording settings turn off is held where it happens, whoever asks: every ticket into the session the control plane signs, the console's, a share link's guest's, an agent's and a file link's, gives none of it, and a file link for it is refused. A session made while one is off is made without that [feature](#session-features) on its node too, so that its own automation does none of it either; one turned off after a session was made holds for its tickets from then on, and is passed to its node within a minute: the session's own automation, `mcp` and `cdp`, does none of it from when its browser next starts. A browser that runs keeps what it started with until it is suspended or resumed.

A **pinned** session is never deleted by itself: `deleteSuspendedAfter` and `maxSessionAge` pass it by. It is pinned with `PUT /api/control/sessions/<id>/pin`, the MCP tool `sessions.pin`, or **Pin** in its menu, by whom `pinning` says; whoever acts on a session unpins it, whatever `pinning` says. The control plane looks at sessions once a minute, and decides again as it deletes one whether it is still due to go: one pinned or resumed meanwhile stays. A session it deletes is recorded as `session.deleted` by Aperture, with the reason. A session on a node that does not answer is deleted the next time it does. A session its node lost is suspended no longer, and `deleteSuspendedAfter` passes it by.

## Sign-in providers

People sign in with a password, a passkey, or through a provider. Passwords and passkeys need no configuration beyond `publicUrl`. There are two ways to add a provider, and both can be used at once.

**In the console**, under **Sign-in providers**, while the control plane runs. This is the way to add one that speaks OAuth 2.0 alone. The dialog starts from a preset that knows the provider's addresses and scopes: Auth0, Authelia, authentik, Dex, GitHub, GitLab, Google, Kanidm, Keycloak, Microsoft Entra ID, Okta, Pocket ID, Zitadel, or a custom OpenID Connect or OAuth 2.0 provider. Each provider says for itself whether people it vouches for are made accounts when they first come, and of which email domains. A provider is asked how it is reached before it is kept enabled; its client secret is sealed with the master key and never told again. The same is `POST /api/control/sign-in-providers` for an admin's token.

**In the settings**, for OpenID Connect providers that are part of the deployment. They are shown in the console and changed in the settings alone; where both name a provider by the same id, the settings win.

| Variable | Module option (`sso.…`) | Type | Default | |
|---|---|---|---|---|
| `APERTURE_CONTROL_SSO_PROVIDERS` | `providers.<id>` | JSON array | `[]` | The providers, each an object as below |
| `APERTURE_CONTROL_SSO_PROVISION` | `provision` | bool | `false` | Make whoever one of these providers vouches for an account when they first sign in. Without, a provider signs in only the people an admin made |
| `APERTURE_CONTROL_SSO_DOMAINS` | `domains` | list, comma-separated | any | The email domains accounts are made for so |
| `APERTURE_CONTROL_SSO_LOOPBACK_HTTP` | `environment` | bool | `false` | Lets an admin add a provider that is reached without TLS on this machine itself, for trying one out. Any other is reached with TLS whatever this says |

A provider in the settings:

| Field | Module option (`sso.providers.<id>.…`) | |
|---|---|---|
| `id` | the attribute's name | What it is known by in addresses: lowercase letters, digits and `-`, and not `credential` |
| `name` | `name` | What the sign-in page calls it. The id by default |
| `issuer` | `issuer` | Its issuer; the discovery document is looked for below it. This or the next is required |
| `discoveryUrl` | `discoveryUrl` | Its discovery document, where that is not below the issuer |
| `clientId` | `clientId` | |
| `clientSecretFile` | `clientSecretFile` | A file with the client secret, which the control plane's user reads |

```nix
services.aperture.control.sso = {
  providers.company = {
    name = "Company";
    issuer = "https://id.example.com";
    clientId = "aperture";
    clientSecretFile = "/run/secrets/aperture-oidc";
  };
  provision = true;
  domains = [ "example.com" ];
};
```

Register the client at the provider with the redirect address `<publicUrl>/api/auth/callback/<id>`, here `https://aperture.example.com/api/auth/callback/company`. A provider signs in the person whose email address it says it verified, and no second factor is asked after it.

## Node

`aperture-executor`. Options are of `services.aperture.node`; a variable with no option goes in its `environment`. Every variable is also a flag: `APERTURE_SESSION_MEMORY` is `--session-memory`.

### Where it is and who it answers to

| Variable | Module option | Type | Default | |
|---|---|---|---|---|
| `APERTURE_LISTEN` | `listen` | address, or `unix:PATH` | `127.0.0.1:7900` | The control plane and the proxy reach it there, and nobody else needs to |
| `APERTURE_NODE` | `name` | string | the machine's host name | The node's name, which no other node of the control plane has |
| `APERTURE_CONTROL_PLANE` | `controlPlane` | URL | module: `http://127.0.0.1:7800`; none | The control plane it registers with. Without one the executor serves whoever holds its operator token |
| `APERTURE_REGISTRATION_TOKEN_FILE` | `registrationTokenFile` | path | module: `<keys>/registration-token` | A file with a registration token of the control plane |
| `APERTURE_TICKET_KEY` | `ticketKeyFile` | path | module: `<keys>/ticket.pub.pem`; none | The public key of the control plane's tickets, PEM. No ticket is taken without it |
| `APERTURE_INTERNAL_URL` | `internalUrl` | URL | the address it listens on | Where the control plane and the proxy reach it |
| `APERTURE_BALANCER_URL` | `environment` | URL | none | Where the proxy reaches it, when that is another address than the control plane uses |
| `APERTURE_PUBLIC_URL` | `environment` | URL | none | Where clients reach this node's sessions directly. Tickets' links then point there and not through the proxy; TLS and [origins](#origins-cors-and-embedding) there are yours |
| `APERTURE_TOKEN_FILE` | `environment` | path | `<data dir>/token`, made when missing | The operator token |
| `APERTURE_NO_VIEWER` | `environment` | flag | off | Leave out the workbench page at `/sessions/<id>/` |
| `APERTURE_METRICS_LISTEN` | `metrics.enable`, `metrics.listen` | address, or `unix:PATH` | module: `127.0.0.1:9464`; none | Where [Prometheus metrics](monitoring.md) are served, at `/metrics`, to anyone who reaches them. Another address than `APERTURE_LISTEN`. None without it |
| `APERTURE_METRICS_NO_PER_SESSION` | `metrics.perSession` | flag | off | Leave out of the metrics what each running session uses, labelled with its id |

### Storage

| Variable | Module option | Type | Default | |
|---|---|---|---|---|
| `APERTURE_DATA_DIR` | fixed by the module | path | module: `/var/lib/aperture-node`; `$XDG_STATE_HOME/aperture` | Sessions' profiles and files, snapshots, the operator token |
| `APERTURE_RUNTIME_DIR` | fixed by the module | path | module: `/run/aperture-node`; `$XDG_RUNTIME_DIR/aperture` | Sockets and the state of running sessions |
| `APERTURE_SNAPSHOT_STORE` | `environment` | `s3://bucket/prefix` or `file:///directory` | none | Where snapshots are kept for every node that names the same place. Without it snapshots are their node's alone. An S3 bucket takes its region, endpoint and credentials from the usual `AWS_*` variables |
| `APERTURE_SESSION_STORE` | `environment` | as above | none | Where a session is put whenever it is suspended, so that another node resumes it |
| `APERTURE_SESSION_LOCKS` | `environment` | flag | off | Say in the session store which sessions this node has, and refuse one another node has. Needs a store that writes a file only if there is none, as S3 does |
| `APERTURE_TRANSFERS` | `environment` | integer, 1 or more | `4` | How many snapshots and sessions are on their way to or from the stores at a time |

### Limits

Resource limits need a control group for each session. `APERTURE_SESSION_SCOPES` has systemd make them: each session is a scope of its own, `aperture-session-<id>.scope` in `aperture-sessions.slice`, of the systemd manager the executor runs under. On a machine without systemd, `APERTURE_SESSION_CGROUPS` names a cgroup v2 directory the executor makes them below. Start the executor in that group, and give its user the directory and its `cgroup.procs` and `cgroup.subtree_control`. The executor refuses to start with a resource limit and neither of the two.

| Variable | Type | Default | |
|---|---|---|---|
| `APERTURE_SESSION_SCOPES` | flag | off | Run each session as a systemd scope |
| `APERTURE_SESSION_CGROUPS` | directory | none | Run each session in a control group below this one, without systemd |
| `APERTURE_SESSION_MEMORY` | size, such as `4G` | none | The memory a session may use. One that needs more loses a process, most likely a tab |
| `APERTURE_SESSION_SWAP` | size | none | The swap a session with a memory limit may use on top of it |
| `APERTURE_SESSION_CPUS` | number, such as `2` or `1.5` | none | The processors' worth of time a session may use |
| `APERTURE_SESSION_TASKS` | integer | none | The processes and threads a session may have |
| `APERTURE_RECORDINGS_CHECK` | time, such as `10m` | `10m` | How often the sessions at rest are looked at for recordings and screenshots kept longer than [`recordingRetention`](#settings) says, which are removed. This one needs no control groups |
| `APERTURE_TAB_CLOSE_AFTER` | time, such as `15m` | `15m` | How long a tab a session's automation opens may sit unused before it closes by itself, unless the automation asks for another time; `0s` for never. A session the control plane's [setting](#settings) `tabAutoCloseAfter` says otherwise of has that instead |
| `APERTURE_TAB_CLOSE_MOST` | time | none | The longest a session's automation may ask a tab to sit unused. A session the setting `tabAutoCloseMax` says otherwise of has that instead |
| `APERTURE_SUSPEND_IDLE_AFTER` | time, such as `30m` | none | How long nobody may use a session before it is suspended. It is resumed when someone reaches it again. This one needs no control groups. A session the control plane's [setting](#settings) `suspendIdleAfter` says otherwise of has that instead |

None of these has a module option: set them in `services.aperture.node.environment`.

### Sessions' browsers and network

**Upgrading a cluster:** Upgrade all control plane replicas and all executors sharing a store before creating Firefox or WebKit sessions. Older versions treat profiles as Chromium's. Do not downgrade while the store contains sessions or snapshots of another engine.

| Variable | Module option | Type | Default | |
|---|---|---|---|---|
| `APERTURE_FEATURES` | `features` | list, comma-separated | module: `sound,uploads,downloads,recordings,clipboard,cdp,devtools,mcp`; none | What the node's sessions offer at most. See [Session features](#session-features) |
| `APERTURE_RTC_PORTS` | `rtcPorts` | range, such as `60000-60999` | any port | The UDP ports sessions' video and sound use. Clients reach them directly, not through the proxy |
| `APERTURE_RTC_ADVERTISED_IP` | `rtcAdvertisedIps` | list of addresses, comma-separated | none | Addresses clients reach those ports at that are not on the machine's interfaces, such as a public address a NAT forwards to it. Each port is offered on them as it is bound here, so the NAT keeps ports as they are. Offered besides the machine's own |
| | `openFirewall` | bool | `false` | Open `rtcPorts` in the firewall |
| `APERTURE_EGRESS_ALLOW` | `environment` | list of addresses and networks | none | Local addresses sessions' browsers may reach, such as `10.1.2.3` or `192.168.0.0/16`. What is local to the machine and its network is otherwise refused them |
| `APERTURE_NETWORK_TCP` | `environment` | `proxied` or `direct` | `proxied` | `proxied`: a browser's TCP goes nowhere but through the session's egress, which holds it to the session's routing. `direct`: out as well, held to nothing, the local network included |
| `APERTURE_NETWORK_UDP` | `environment` | `none` or `direct` | `none` | `none`: a browser has no UDP, so pages' own WebRTC has no way out. `direct`: out, held to nothing |
| `APERTURE_NO_GPU` | `environment` | flag | off | Draw sessions on the CPU also where a GPU works |
| `APERTURE_UPLOAD_MOST` | `environment` | size, such as `16G`; `0` for any size | `1G` | The largest file put into a session the control plane says nothing of, which is none of those it makes: it says [`uploadMaxSize`](#settings) of each. A file is also refused, as `507`, where the disk the sessions' files are on has less free than it and 256 MiB more |
| `--browser-arg` | | flag, repeatable | none | An argument for Chromium and Firefox. WebKitGTK uses its own host. It has no variable |

The package sets the programs a session runs: `APERTURE_CHROMIUM`, `APERTURE_FIREFOX`, `APERTURE_WEBKIT`, `APERTURE_CERTUTIL`, `APERTURE_BWRAP`, `APERTURE_PASTA`, `APERTURE_FFMPEG`, `APERTURE_TAR`, `APERTURE_ZSTD`, `APERTURE_CURSOR_THEME`, `APERTURE_GST_PLUGIN_PATH`. Each can be set to another. Firefox DevTools requires the packaged Firefox with its matching Toolbox frontend under `share/aperture/firefox-devtools`. The runner mounts a read-only AutoConfig in the browser sandbox. With a custom Firefox binary and no matching frontend, turn off `devtools`. `APERTURE_WEBKIT` points to Aperture's executable WebKitGTK helper, not a general-purpose browser.

`aperture-runner serve`, which is what the container image runs, takes the browser and network settings above, and `APERTURE_ENGINE` (`--engine`: [browser](using.md#choosing-a-browser), `chromium` by default), `APERTURE_DATA` (required: the session's directory), `APERTURE_LISTEN`, `APERTURE_RUNTIME_DIR`, `APERTURE_TOKEN_FILE`, `APERTURE_TICKET_KEY`, `APERTURE_SESSION_ID`, `APERTURE_CORS_ORIGINS` and `APERTURE_UPLOAD_MOST`.

### What a session's browser sees of the machine

A session's browser runs in a sandbox with an `/etc` of its own, read only. What is in it:

| In the browser's `/etc` | Whose | Why |
|---|---|---|
| `passwd`, `group` | the session's | One user, `browser`, with the numbers the node runs as: the browser asks who it is |
| `nsswitch.conf` | the session's | Users from those files, names from `hosts` and then the resolver |
| `hosts` | the session's | `localhost` and nothing else. The names in the machine's `hosts` are not the browser's to know |
| `resolv.conf` | the session's | Only for a browser with a network of its own: it asks the session for names |
| `chromium/policies/managed`, `opt/chrome/policies/managed` | the session's | The browser's policy, which it reads from nowhere else |
| `fonts` | the machine's | How fonts are found and chosen |
| `ssl/certs`, `ssl/cert.pem`, `ssl/trust-source`, `pki/tls/certs`, `pki/tls/cert.pem`, `pki/ca-trust`, `ca-certificates` | the machine's | The certificate authorities the machine trusts, where its distribution keeps them, for the libraries of the browser that ask for them. The browser checks the sites it goes to against the authorities it comes with |
| `localtime` | the machine's | The time zone |
| `static` | the machine's | NixOS only: a link into `/nix/store`, which the files above are links through |
| `glvnd`, `drirc` | the machine's | Only for a browser that draws on a GPU: which drivers there are and how they are set |

Each of the machine's is there only where the machine has it. Nothing else of the machine's `/etc` is in the sandbox: not its `machine-id`, `os-release`, its users or its services' settings. The machine's name is not among what is kept from the browser: the sandbox is called what the machine is.

Outside `/etc` the browser sees, read only, `/usr`, `/lib`, `/lib64`, `/bin`, `/nix/store` and `/var/cache/fontconfig`, and with a GPU `/run/opengl-driver`, `/sys/dev/char`, `/sys/devices` and the `/dev/nvidia*` devices there are. With a GPU it is also given the runner's `GBM_BACKENDS_PATH`, `__EGL_VENDOR_LIBRARY_DIRS`, `__EGL_VENDOR_LIBRARY_FILENAMES`, `LIBVA_DRIVERS_PATH` and `LIBVA_DRIVER_NAME`, and `APERTURE_GPU_LIBRARY_PATH` as its `LD_LIBRARY_PATH`, which the container image sets to where a runtime puts NVIDIA's libraries. Whoever holds a session can read these through its DevTools, so nothing secret belongs in `/nix/store` or anywhere else that every user of the machine may read.

The browser has processes and a `/proc` of its own. Where the runner has `APERTURE_SHARED_PROC=1`, it shares the runner's instead and sees the runner's other processes: for a container whose `/proc` has something mounted over it, where no other can be mounted (see [the container image](install.md#container-image)).

## Session features

A feature is something a session offers only where it is turned on. A node's sessions offer what the node does and never more; a session tells its clients which it has, and what is off is refused to everyone.

| Feature | What it turns on |
|---|---|
| `sound` | Tabs are heard |
| `uploads` | Clients put files into the session, for pages that ask for some |
| `downloads` | The browser downloads files |
| `recordings` | Tabs are recorded, and screenshots kept |
| `clipboard` | What is copied passes between the session and its clients |
| `mcp` | The session's automation endpoint. The browser tools of the control plane's `/mcp` go through it |
| `cdp` | The raw CDP endpoint, and storage state |
| `devtools` | The browser inspector in the workbench, independently of the raw CDP endpoint |
| `tunnel` | Clients attach tunnels, for routing rules that say `via: local` |

`sound` and `cdp` are only available on Chromium, even when enabled on the node. Standalone sessions enable [DevTools](using.md#devtools) by default on all three engines; `--feature -devtools` turns it off. Other features are off unless named. The node module names all but `tunnel`; add it to `services.aperture.node.features` to let people reach services on their own machines from a session. On the command line a name with `-` before it turns a feature off again, and the last word on one counts: `--feature +sound --feature -uploads`.

The WebKit package includes WebInspectorUI extracted from its own WebKitGTK library. If supplying your own `APERTURE_WEBKIT` launcher at `<prefix>/bin/webkit`, run `bash nix/webkit-inspector.sh /path/to/libwebkitgtk-6.0.so.4 <prefix>/share/aperture/inspector` with the matching library and `gresource` installed. This directory must be trusted and read-only to sessions.

## Proxy

Options of `services.aperture.proxy`, which runs Traefik with its static configuration in its environment.

| Module option | Type | Default | |
|---|---|---|---|
| `address` | string | `:80` | Where it listens for everyone. It speaks no TLS: see [TLS](install.md#tls) |
| `controlUrl` | URL | `http://127.0.0.1:7800` | Where it reaches the control plane |
| `pollInterval` | string | `2s` | How often it asks for its routes. A node that registers is routed to this soon after |
| `tokenEnvironmentFile` | path | `<keys>/proxy.env` | A file that sets `TRAEFIK_PROVIDERS_HTTP_HEADERS_AUTHORIZATION` to `Bearer ` and the proxy token |
| `openFirewall` | bool | `false` | Open the port of `address` |
| `package` | package | `pkgs.traefik` | |
| `environment` | attribute set | `{}` | More of Traefik's static configuration, as its `TRAEFIK_` variables |

Another proxy can stand in its place if it does what this one is told to: the routes are served, as Traefik's dynamic configuration, at `GET /api/control/route/traefik` for the proxy token. Every request below `/n/<node>/` is first asked of the control plane at `GET /api/control/route/admit`, with the original address in `X-Forwarded-Uri`; the `Authorization` header of the answer replaces the request's, the cookies are taken off, the `/n/<node>` prefix is stripped, and the request goes to the node. Everything else goes to the control plane.

## Keys

Options of `services.aperture.keys`.

| Module option | Type | Default | |
|---|---|---|---|
| `enable` | bool | `false` (`true` with `standalone`) | Make the secrets of a deployment on this machine, once |
| `directory` | path | `/var/lib/aperture-keys` | Where they are kept |

[Install](install.md#keys-and-tokens) lists the files.

## Origins: CORS and embedding

There is no list of allowed origins on the control plane, and none is needed for the usual case.

- **The REST API** (`/api/control/*`) sends no CORS headers. A page of another origin cannot call it from a browser; call it from your backend.
- **`/mcp` and the OAuth endpoints** answer pages of any origin. They take no cookies, so a page gets nothing by it that it would not get from anywhere else.
- **Signing in** takes requests from pages of `publicUrl` alone.
- **A session's own routes on a node** are closed to pages of other origins unless the node names them: `APERTURE_CORS_ORIGINS` (or `--cors-origin`, repeatable) takes origins such as `https://app.example.com`, or `*` for any. Set it in `services.aperture.node.environment` on every node. A page that [embeds a session](using.md#embedding-a-session) with a ticket needs this only for what it fetches from the session over HTTP, such as the lists of files and recordings; the session's socket, and the picture, input and sound that go over it, are not held to it.
- **The same routes through the proxy** are not open to other origins yet, whatever the node names. Before a request that carries a ticket in a header, a browser asks whether it may, without the ticket, and the proxy's admission refuses what carries none. So a page on another origin than the proxy's gets the workbench with its picture, input, tabs and sound, and its file and recording lists fail. Serve the embedding page from the proxy's origin, or give nodes an `APERTURE_PUBLIC_URL` of their own, where those lists matter.
- **Framing**: the console and the workbench send no header that forbids showing them in a frame of another page.
