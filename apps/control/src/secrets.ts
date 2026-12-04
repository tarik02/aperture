import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { Digest, SecureRandom } from "effect/crypto";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";

const SECRET_BYTES = 32;

/** A new secret that nobody guesses; the prefix tells what kind it is to whoever finds one. */
export const make = Effect.fn("Secrets.make")(function* (prefix: string) {
  const random = yield* SecureRandom.SecureRandom;
  const bytes = yield* random.randomBytes(SECRET_BYTES);
  return `${prefix}_${Base64Url.encode(bytes)}`;
});

/**
 * What is kept of a secret in place of it. A plain digest is enough: the secrets are
 * random and long, so there is nothing to guess them from.
 */
export const hash = Effect.fn("Secrets.hash")(function* (secret: string) {
  const digest = yield* Digest.Digest;
  return yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(secret));
});

/**
 * Whether two digests are one, in a time that says nothing of where they part. Digests
 * of one kind are of one length, which is no secret.
 */
export const same = (one: string, other: string) => {
  let parted = one.length ^ other.length;
  for (let at = 0; at < one.length; at += 1) {
    parted |= one.charCodeAt(at) ^ other.charCodeAt(at % (other.length || 1));
  }
  return parted === 0;
};

export const id = SecureRandom.SecureRandom.use((random) => random.uuidV7());

export const layer = Layer.merge(NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest);
