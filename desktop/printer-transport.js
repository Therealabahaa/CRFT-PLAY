'use strict';
const fs = require('node:fs');
const cp = require('node:child_process');
const { app, ipcMain } = require('electron');
// ---------- cash drawer ----------
// The drawer is plugged into the receipt printer, which opens it when it receives the standard ESC/POS "pulse" command (ESC p pin on off).
// The command is sent as a RAW job straight to the Windows printer (nothing is printed). Both drawer pins are pulsed, because printers differ.
// If KUR_DRAWER_FILE is set (testing), the printer name and bytes are written to that file instead.
const DRAWER_HEX = '1B 70 00 19 FA 1B 70 01 19 FA';
const DRAWER_CS = `using System; using System.Runtime.InteropServices;
public class KurRaw {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)] public class DOCINFOA { [MarshalAs(UnmanagedType.LPStr)] public string pDocName; [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile; [MarshalAs(UnmanagedType.LPStr)] public string pDataType; }
  [DllImport("winspool.Drv", EntryPoint = "OpenPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true)] public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string n, out IntPtr h, IntPtr d);
  [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true)] public static extern bool ClosePrinter(IntPtr h);
  [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterA", SetLastError = true, CharSet = CharSet.Ansi, ExactSpelling = true)] public static extern bool StartDocPrinter(IntPtr h, Int32 level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);
  [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true)] public static extern bool EndDocPrinter(IntPtr h);
  [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true)] public static extern bool StartPagePrinter(IntPtr h);
  [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true)] public static extern bool EndPagePrinter(IntPtr h);
  [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true)] public static extern bool WritePrinter(IntPtr h, IntPtr b, Int32 n, out Int32 w);
  public static string Send(string printer, byte[] bytes) {
    IntPtr h; if (!OpenPrinter(printer, out h, IntPtr.Zero)) return "Windows cannot open the printer '" + printer + "' (error " + Marshal.GetLastWin32Error() + ")";
    string err = null; DOCINFOA di = new DOCINFOA(); di.pDocName = "crft Play"; di.pDataType = "RAW";
    if (StartDocPrinter(h, 1, di)) {
      if (StartPagePrinter(h)) { IntPtr p = Marshal.AllocCoTaskMem(bytes.Length); Marshal.Copy(bytes, 0, p, bytes.Length); int w; if (!WritePrinter(h, p, bytes.Length, out w)) err = "The printer did not accept the command (error " + Marshal.GetLastWin32Error() + ")"; Marshal.FreeCoTaskMem(p); EndPagePrinter(h); }
      else err = "The printer did not start the job (error " + Marshal.GetLastWin32Error() + ")";
      EndDocPrinter(h);
    } else err = "The printer did not start the job (error " + Marshal.GetLastWin32Error() + ")";
    ClosePrinter(h); return err == null ? "OK" : err;
  }
}`;
// Compiling the little printing helper takes ~5 s, so ONE PowerShell stays running in the background (started when crft Play starts) and each
// drawer press or slip is just a line sent to it: "<bytes as base64>|<printer name>" in, "RESULT|OK" (or a clear error) out.
const DRAWER_LOOP = `Add-Type -TypeDefinition @'\n${DRAWER_CS}\n'@\n[Console]::Out.WriteLine('READY')\nwhile (($line = [Console]::In.ReadLine()) -ne $null) {\n  try { $i = $line.IndexOf('|'); $b = [Convert]::FromBase64String($line.Substring(0, $i)); [Console]::Out.WriteLine('RESULT|' + [KurRaw]::Send($line.Substring($i + 1), $b)) }\n  catch { [Console]::Out.WriteLine('RESULT|' + $_.Exception.Message) }\n}`;
let drawerProc = null,
  drawerWaiting = null,
  drawerReady = null;
function drawerHelper() {
  // starts the background helper (once) and resolves when it is ready to take commands
  if (drawerProc && drawerReady) return drawerReady;
  let buf = '',
    onReady;
  drawerReady = new Promise((r) => {
    onReady = r;
  });
  const p = (drawerProc = cp.spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-InputFormat',
      'None',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      Buffer.from(DRAWER_LOOP, 'utf16le').toString('base64'),
    ],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
  ));
  p.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line === 'READY') onReady(true);
      else if (line.startsWith('RESULT|') && drawerWaiting) {
        const w = drawerWaiting;
        drawerWaiting = null;
        w(line.slice(7));
      }
    }
  });
  const dead = () => {
    if (drawerProc === p) {
      drawerProc = null;
      drawerReady = null;
    }
    onReady(false);
    if (drawerWaiting) {
      const w = drawerWaiting;
      drawerWaiting = null;
      w('The printing helper stopped — try again');
    }
  };
  p.on('exit', dead);
  p.on('error', dead);
  p.stderr.on('data', () => {});
  return drawerReady;
}
let drawerChain = Promise.resolve();
function drawerSend(printer, bytes) {
  // one job at a time (a drawer pulse or a whole slip)
  const run = async () => {
    if (!(await Promise.race([drawerHelper(), new Promise((r) => setTimeout(() => r(false), 25000))])))
      return 'Could not start the printing helper';
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        drawerWaiting = null;
        resolve('The printer did not answer');
      }, 30000);
      drawerWaiting = (r) => {
        clearTimeout(t);
        resolve(r);
      };
      drawerProc.stdin.write(`${Buffer.from(bytes).toString('base64')}|${printer}\n`);
    });
  };
  const result = drawerChain.then(run, run);
  drawerChain = result.catch(() => {});
  return result;
}
// the receipt printer's Windows name: the one chosen in Settings, else the Windows default (Electron often can't tell which that is, so Windows itself is asked)
async function receiptPrinter(sender, wanted) {
  let name = String(wanted || '');
  if (!name || name === '__ask') {
    const list = await sender.getPrintersAsync();
    name = (list.find((p) => p.isDefault) || {}).name || '';
    if (!name)
      name = await new Promise((resolve) =>
        cp.execFile(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            '(Get-WmiObject Win32_Printer | Where-Object { $_.Default }).Name',
          ],
          { windowsHide: true, timeout: 10000 },
          (_err, so) =>
            resolve(
              String(so || '')
                .trim()
                .split(/\r?\n/)[0] || ''
            )
        )
      );
    if (!name && list.length === 1) name = list[0].name;
  }
  return name;
}

function registerDrawer() {
  app.on('will-quit', () => {
    try {
      drawerProc?.kill();
    } catch {
      /* already gone */
    }
  });
  if (process.platform === 'win32' && !process.env.KUR_DRAWER_FILE)
    app.whenReady().then(() => setTimeout(() => drawerHelper(), 4000)); // warm it up shortly after start, so the first press is instant
  ipcMain.handle('kur:openDrawer', async (e, wanted) => {
    try {
      const name = await receiptPrinter(e.sender, wanted);
      if (!name)
        return {
          ok: false,
          error:
            'No printer chosen — pick the receipt printer in Settings → Printing (the one the drawer is plugged into)',
        };
      if (process.env.KUR_DRAWER_FILE) {
        fs.writeFileSync(process.env.KUR_DRAWER_FILE, `${name}|${DRAWER_HEX}`);
        return { ok: true, printer: name };
      }
      const text = String(await drawerSend(name, Buffer.from(DRAWER_HEX.replace(/ /g, ''), 'hex'))).trim();
      return text === 'OK'
        ? { ok: true, printer: name }
        : { ok: false, error: text.split('\n').pop().slice(0, 200) || 'The drawer did not open' };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });
}
module.exports = { registerDrawer, receiptPrinter, drawerSend };
