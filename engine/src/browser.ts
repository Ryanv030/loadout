// Opening the sign-in page. By default it goes to the default browser, which puts it in whichever profile is in
// front. A sign-in server may name a browser profile instead ("profile" in its login): the page is then opened in
// that profile of Dia through Dia's own scripting, so the approval reaches the right account wherever the sign-in
// was started from. If that cannot be done (Dia is not there, has no window, has no profile by that name, or macOS
// was not allowed to control it), the page opens the default way and the reason is said.
import { execFile, spawn } from 'node:child_process';

// The address and the profile name are passed as arguments, never written into the script.
const DIA_SCRIPT = [
  'on run argv',
  '  tell application "Dia"',
  '    with timeout of 60 seconds',
  '      set t to make new tab at end of tabs of profile (item 2 of argv) of window 1 with properties {URL:(item 1 of argv)}',
  '      focus t',
  '      activate',
  '    end timeout',
  '  end tell',
  'end run',
].join('\n');

export type BrowserIo = {
  // Resolves true when the script ran without an error.
  script(source: string, args: string[]): Promise<boolean>;
  open(url: string): void;
};

export const realBrowserIo: BrowserIo = {
  script: (source, args) =>
    new Promise((resolve) => {
      // 75 seconds: the first time, macOS asks whether this may control Dia, and waits for the answer.
      execFile('/usr/bin/osascript', ['-e', source, ...args], { timeout: 75_000 }, (err) => resolve(!err));
    }),
  open: (url) => {
    spawn('/usr/bin/open', [url], { stdio: 'ignore', detached: true }).unref();
  },
};

export async function openSignIn(url: string, profile: string | undefined, log: (line: string) => void, io: BrowserIo = realBrowserIo): Promise<void> {
  if (profile) {
    log(`opening the sign-in page in the "${profile}" profile of Dia`);
    if (await io.script(DIA_SCRIPT, [url, profile])) return;
    log(`could not open it in the "${profile}" profile of Dia, so it is opening in your default browser. Check which profile it lands in before you approve`);
  } else log('opening the sign-in page in your browser');
  io.open(url);
}
