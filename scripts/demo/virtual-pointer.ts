import { connect } from 'node:net';

/**
 * Keeps a wlr virtual pointer alive on a Wayland compositor, speaking the wire protocol directly (no libwayland, no
 * helper binary). A headless sway has no input devices, so its seat advertises no pointer and Firefox never gets a
 * wl_pointer; with this device registered, `swaymsg seat seat0 cursor set/press/release` reaches the page like a mouse.
 */
const WL_DISPLAY = 1;
const REGISTRY = 2;
const CALLBACK = 3;
const MANAGER = 4;
const POINTER = 5;
const SYNC = 6;
const MANAGER_INTERFACE = 'zwlr_virtual_pointer_manager_v1';

const word = (value: number) => { const buffer = Buffer.alloc(4); buffer.writeUInt32LE(value); return buffer; };
const string = (value: string) => {
  const bytes = Buffer.from(`${value}\0`);
  return Buffer.concat([word(bytes.length), bytes, Buffer.alloc((4 - (bytes.length % 4)) % 4)]);
};
const message = (object: number, opcode: number, ...args: Buffer[]) => {
  const body = Buffer.concat(args);
  return Buffer.concat([word(object), word(((8 + body.length) << 16) | opcode), body]);
};

export type VirtualPointer = { close(): void };

/** Resolves once the compositor has accepted the device; rejects when it has no virtual pointer manager or reports an error. */
export async function holdVirtualPointer(socketPath: string): Promise<VirtualPointer> {
  const ready = Promise.withResolvers<void>();
  const socket = connect(socketPath);
  let pending = Buffer.alloc(0);
  let managerName: { name: number; version: number } | undefined;
  let step: 'globals' | 'device' = 'globals';

  const onEvent = (object: number, opcode: number, body: Buffer) => {
    if (object === WL_DISPLAY && opcode === 0) {
      const length = body.readUInt32LE(8);
      ready.reject(new Error(`Wayland error ${body.readUInt32LE(4)} on object ${body.readUInt32LE(0)}: ${body.subarray(12, 12 + length - 1).toString()}`));
    } else if (object === REGISTRY && opcode === 0) {
      const name = body.readUInt32LE(0);
      const length = body.readUInt32LE(4);
      const iface = body.subarray(8, 8 + length - 1).toString();
      const version = body.readUInt32LE(8 + length + ((4 - (length % 4)) % 4));
      if (iface === MANAGER_INTERFACE) managerName = { name, version: Math.min(version, 2) };
    } else if (object === CALLBACK && opcode === 0 && step === 'globals') {
      if (!managerName) { ready.reject(new Error(`${MANAGER_INTERFACE} is not offered by the compositor`)); return; }
      step = 'device';
      socket.write(Buffer.concat([
        message(REGISTRY, 0, word(managerName.name), string(MANAGER_INTERFACE), word(managerName.version), word(MANAGER)),
        message(MANAGER, 0, word(0), word(POINTER)),        // create_virtual_pointer(seat = null)
        message(WL_DISPLAY, 0, word(SYNC)),
      ]));
    } else if (object === SYNC && opcode === 0) ready.resolve();
  };

  socket.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length >= 8) {
      const size = pending.readUInt32LE(4) >>> 16;
      if (pending.length < size) break;
      onEvent(pending.readUInt32LE(0), pending.readUInt32LE(4) & 0xffff, pending.subarray(8, size));
      pending = pending.subarray(size);
    }
  });
  socket.once('error', ready.reject);
  socket.once('connect', () => socket.write(Buffer.concat([message(WL_DISPLAY, 1, word(REGISTRY)), message(WL_DISPLAY, 0, word(CALLBACK))])));
  try { await ready.promise; } catch (error) { socket.destroy(); throw error; }
  return { close: () => socket.destroy() };
}
