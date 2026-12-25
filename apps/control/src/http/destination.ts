import * as IpNetwork from "effect/net/IpNetwork";
import * as NetAddress from "effect/net/NetAddress";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

/** This machine, as an address names it. */
const HERE = ["127.0.0.0/8", "::1/128"].map(IpNetwork.fromStringUnsafe);

/**
 * Where no node is: the addresses a machine has for its own link alone, where clouds
 * answer a machine about itself, and the ones that are no address of anything.
 */
const NOWHERE = ["169.254.0.0/16", "fe80::/10", "0.0.0.0/8", "::/128"].map(
  IpNetwork.fromStringUnsafe,
);

const ipOf = (host: string) =>
  Option.map(Result.getSuccess(NetAddress.ipFromString(host.replace(/^\[|\]$/gu, ""))), (address) =>
    NetAddress.toCanonical(address),
  );

const within = (networks: ReadonlyArray<IpNetwork.IpNetwork>, host: string) =>
  Option.exists(ipOf(host), (address) => networks.some(IpNetwork.contains(address)));

export const here = (host: string) =>
  within(HERE, host) || host === "localhost" || host.endsWith(".localhost");

export const nowhere = (host: string) => within(NOWHERE, host);

// Nodes can be private; a webhook must leave the local network. In addition to
// private, loopback and link-local, rule out shared space, special assignments,
// documentation, benchmarking, multicast and reserved addresses.
const NOT_PUBLIC = [
  ...HERE,
  ...NOWHERE,
  ...[
    "100.64.0.0/10",
    "192.0.0.0/24",
    "192.0.2.0/24",
    "192.88.99.0/24",
    "198.18.0.0/15",
    "198.51.100.0/24",
    "203.0.113.0/24",
    "224.0.0.0/3",
  ].map(IpNetwork.fromStringUnsafe),
];

export const publicIpv4 = (address: NetAddress.Ipv4Address) =>
  !NetAddress.isPrivate(address) && !NOT_PUBLIC.some(IpNetwork.contains(address));
