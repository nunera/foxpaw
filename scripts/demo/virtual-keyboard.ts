import { spawn } from 'node:child_process';

export type VirtualKeyboard = {
  /** One command for virtual-keyboard.py (`chord ctrl+alt+p`, `key End`, `text io`); resolves when the keys have been sent. */
  send(command: string): Promise<void>;
  close(): void;
};

/** Starts virtual-keyboard.py against the compositor named in `env` (WAYLAND_DISPLAY, XDG_RUNTIME_DIR). */
export function startKeyboard(python: string, script: string, env: Record<string, string | undefined>): VirtualKeyboard {
  const child = spawn(python, [script], { env: env as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'inherit'] });
  let waiting: PromiseWithResolvers<void> | undefined;
  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
    if (output.includes('ok\n')) { output = ''; waiting?.resolve(); }
  });
  const stopped = (reason: string) => waiting?.reject(new Error(`virtual-keyboard.py ${reason}`));
  child.once('exit', (code) => stopped(`exited with code ${code}`));
  child.once('error', (error) => stopped(error.message));
  return {
    async send(command) {
      waiting = Promise.withResolvers<void>();
      child.stdin.write(`${command}\n`);
      await waiting.promise;
    },
    close: () => { child.kill(); },
  };
}
