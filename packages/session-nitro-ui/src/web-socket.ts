import { Listeners } from "./listeners.ts";
import { Socket } from "./native/Socket.nitro.ts";

interface SocketEvents {
  readonly open: object;
  readonly message: { readonly data: string | ArrayBuffer };
  readonly close: { readonly code: number; readonly reason: string };
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;

/** What the client uses of a `WebSocket`. */
export class SessionSocket extends Listeners<SocketEvents> {
  readonly OPEN = OPEN;
  binaryType = "arraybuffer";
  readyState = CONNECTING;
  readonly #native: Socket;

  constructor(url: string) {
    super();
    this.#native = new Socket(url);
    this.#native.open(
      () => {
        this.readyState = OPEN;
        this.tell("open", {});
      },
      (data) => this.tell("message", { data }),
      (data) => this.tell("message", { data }),
      (code, reason) => {
        this.readyState = CLOSED;
        this.tell("close", { code, reason });
      },
    );
  }

  send(message: Uint8Array<ArrayBuffer>): void {
    this.#native.send(() => whole(message));
  }

  close(): void {
    this.readyState = CLOSED;
    this.#native.close();
  }
}

/** The bytes alone, where they are a part of more memory. */
export const whole = ({ buffer, byteOffset, byteLength }: Uint8Array<ArrayBuffer>): ArrayBuffer =>
  byteLength === buffer.byteLength ? buffer : buffer.slice(byteOffset, byteOffset + byteLength);
