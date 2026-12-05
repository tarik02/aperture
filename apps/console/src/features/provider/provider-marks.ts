import auth0 from "#/features/provider/marks/auth0.svg";
import authelia from "#/features/provider/marks/authelia.svg";
import authentik from "#/features/provider/marks/authentik.svg";
import dex from "#/features/provider/marks/dex.svg";
import github from "#/features/provider/marks/github.svg";
import gitlab from "#/features/provider/marks/gitlab.svg";
import google from "#/features/provider/marks/google.svg";
import kanidm from "#/features/provider/marks/kanidm.svg";
import keycloak from "#/features/provider/marks/keycloak.svg";
import microsoft from "#/features/provider/marks/microsoft.svg";
import okta from "#/features/provider/marks/okta.svg";
import pocketId from "#/features/provider/marks/pocket-id.svg";
import zitadel from "#/features/provider/marks/zitadel.svg";

/**
 * The marks that are drawn, by what a provider says its own is: the id of what is known
 * of it. Where each is from is told beside the files.
 */
const MARKS: Readonly<Record<string, string>> = {
  auth0,
  authelia,
  authentik,
  dex,
  entra: microsoft,
  github,
  gitlab,
  google,
  kanidm,
  keycloak,
  okta,
  "pocket-id": pocketId,
  zitadel,
};

export const providerMark = (icon: string | null | undefined) =>
  icon == null ? undefined : MARKS[icon];
