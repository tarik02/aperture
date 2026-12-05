import { Scope } from "@aperture-browser/control-api";

type Level = { readonly scope: Scope; readonly lets: string };

/**
 * What an app may be let do, by what it is done to: each thing in a row with the scopes
 * there are for it, the lesser first. What only an admin does stands apart from the rest.
 */
export const GROUPS: ReadonlyArray<{
  readonly label: string;
  readonly things: ReadonlyArray<{ readonly name: string; readonly levels: ReadonlyArray<Level> }>;
}> = [
  {
    label: "Sessions and snapshots",
    things: [
      {
        name: "Sessions",
        levels: [
          { scope: "sessions:read", lets: "See and watch" },
          { scope: "sessions:write", lets: "Create, drive, delete" },
        ],
      },
      {
        name: "Snapshots",
        levels: [
          { scope: "snapshots:read", lets: "See" },
          { scope: "snapshots:write", lets: "Save, change, delete" },
        ],
      },
    ],
  },
  {
    label: "Workspaces and account",
    things: [
      {
        name: "Workspaces",
        levels: [
          { scope: "workspaces:read", lets: "See, with members" },
          { scope: "workspaces:write", lets: "Create, set members" },
        ],
      },
      { name: "API tokens", levels: [{ scope: "tokens:write", lets: "See, make and revoke" }] },
      {
        name: "Events",
        levels: [{ scope: "events:read", lets: "See what was done, and by whom" }],
      },
    ],
  },
  {
    label: "Administration",
    things: [
      {
        name: "Nodes and accounts",
        levels: [{ scope: "admin", lets: "All that only an admin does" }],
      },
    ],
  },
];

/** What an app that asks for nothing in particular is offered: to drive sessions. */
export const USUAL: ReadonlyArray<Scope> = ["sessions:write", "snapshots:read"];

const isScope = (given: string): given is Scope => Scope.literals.some((scope) => scope === given);

/** An authorization request as the address of this page carries it. */
export type Asked = {
  clientId: string;
  redirectUri: string;
  state: string | undefined;
  codeChallenge: string;
  scopes: ReadonlyArray<Scope>;
};

export const askedIn = (search: string): Asked | undefined => {
  const query = new URLSearchParams(search);
  const [clientId, redirectUri, codeChallenge] = [
    query.get("client_id"),
    query.get("redirect_uri"),
    query.get("code_challenge"),
  ];
  if (clientId === null || redirectUri === null || codeChallenge === null) {
    return undefined;
  }
  return {
    clientId,
    redirectUri,
    codeChallenge,
    state: query.get("state") ?? undefined,
    scopes: (query.get("scope") ?? "").split(" ").filter(isScope),
  };
};
