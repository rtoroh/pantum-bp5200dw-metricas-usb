using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.WebSockets;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace PantumAgent
{
    internal static class PantumNative
    {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibraryExW(string lpFileName, IntPtr hFile, uint dwFlags);

        [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true)]
        private static extern IntPtr GetProcAddress(IntPtr hModule, string lpProcName);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool FreeLibrary(IntPtr hModule);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
        private struct UsbDeviceName
        {
            public int Size;
            [MarshalAs(UnmanagedType.U1)] public bool Monopolize;
            public int Timeout;
            public int Type;
            public uint LocationID;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Name;
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        private struct InfoPkt
        {
            public int iSize;
            public IntPtr pData;
        }

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int FilterGetStatusInfo(
            ref UsbDeviceName dev, int statusType, int checkSize, int parseFormat,
            uint timeout, ref InfoPkt pkt, int structSize);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int LoadCfg(
            [MarshalAs(UnmanagedType.LPStr)] string cfgPath,
            [MarshalAs(UnmanagedType.LPStr)] string modulePath);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int SetLog(
            [MarshalAs(UnmanagedType.LPStr)] string path, uint a2, int a3);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate void FreePtr(IntPtr p);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate IntPtr GetErrorStr(int errorCode);

        private static string FormatError(GetErrorStr getErrorStr, int code)
        {
            if (getErrorStr != null)
            {
                try
                {
                    IntPtr ptr = getErrorStr(code);
                    if (ptr != IntPtr.Zero)
                    {
                        string desc = Marshal.PtrToStringAnsi(ptr);
                        if (!string.IsNullOrEmpty(desc))
                            return code + " (" + desc + ")";
                    }
                }
                catch { }
            }
            return code.ToString();
        }

        private static string ExecuteSingle(
            FilterGetStatusInfo query,
            FreePtr freePtr,
            GetErrorStr getErrorStr,
            string deviceName,
            int statusType,
            uint timeoutMs,
            int maxRetries,
            int retryDelayMs)
        {
            int attempt = 0;
            while (true)
            {
                var dev = new UsbDeviceName();
                dev.Size = Marshal.SizeOf(typeof(UsbDeviceName));
                dev.Name = deviceName;

                var pkt = new InfoPkt();
                int ret = query(ref dev, statusType, 0, 1 /* Json */, timeoutMs, ref pkt, dev.Size);

                if (ret == 0)
                {
                    try
                    {
                        if (pkt.pData == IntPtr.Zero || pkt.iSize <= 0) return "";
                        byte[] buf = new byte[pkt.iSize];
                        Marshal.Copy(pkt.pData, buf, 0, pkt.iSize);
                        return Encoding.UTF8.GetString(buf).TrimEnd('\0');
                    }
                    finally
                    {
                        if (freePtr != null && pkt.pData != IntPtr.Zero) freePtr(pkt.pData);
                    }
                }

                bool isTransient = (ret == 23 || ret == 33);
                if (isTransient && attempt < maxRetries)
                {
                    attempt++;
                    Thread.Sleep(retryDelayMs);
                    continue;
                }

                throw new Exception(
                    "TL_USB_Filter_GetStatusInfo devolvio " + FormatError(getErrorStr, ret) +
                    " (statusType=" + statusType + ", intentos=" + (attempt + 1) + ")");
            }
        }

        public static string[] QueryBoth(string driverDir, string deviceName, uint timeoutMs, int maxRetries)
        {
            string libPath = Path.Combine(driverDir, "libptcom.dll");
            if (!File.Exists(libPath))
                throw new FileNotFoundException("No se encontro libptcom.dll en " + driverDir);

            IntPtr h = LoadLibraryExW(libPath, IntPtr.Zero, 0x8 /* LOAD_WITH_ALTERED_SEARCH_PATH */);
            if (h == IntPtr.Zero)
                throw new Exception("LoadLibraryEx fallo, error Win32 " + Marshal.GetLastWin32Error());

            try
            {
                IntPtr pe = GetProcAddress(h, "PTCOM_GetErrorStr");
                GetErrorStr getErrorStr = pe == IntPtr.Zero
                    ? null
                    : (GetErrorStr)Marshal.GetDelegateForFunctionPointer(pe, typeof(GetErrorStr));

                IntPtr ps = GetProcAddress(h, "TL_SetLogFile");
                if (ps != IntPtr.Zero)
                {
                    var setLog = (SetLog)Marshal.GetDelegateForFunctionPointer(ps, typeof(SetLog));
                    setLog(Path.Combine(Path.GetTempPath(), "pantum_bp5200_metrics.log"), 1, 1);
                }

                IntPtr pc = GetProcAddress(h, "TL_LoadProductCfgFile");
                if (pc == IntPtr.Zero)
                    throw new Exception("No se encontro TL_LoadProductCfgFile");
                var loadCfg = (LoadCfg)Marshal.GetDelegateForFunctionPointer(pc, typeof(LoadCfg));
                int cfgRet = loadCfg(
                    Path.Combine(driverDir, "product.cfg"),
                    Path.Combine(driverDir, "product_modules"));
                if (cfgRet != 0)
                    throw new Exception("TL_LoadProductCfgFile devolvio " + FormatError(getErrorStr, cfgRet));

                IntPtr p = GetProcAddress(h, "TL_USB_Filter_GetStatusInfo");
                if (p == IntPtr.Zero)
                    throw new Exception("No se encontro TL_USB_Filter_GetStatusInfo");
                var query = (FilterGetStatusInfo)Marshal.GetDelegateForFunctionPointer(p, typeof(FilterGetStatusInfo));

                IntPtr pf = GetProcAddress(h, "PTCOM_Free");
                FreePtr freePtr = pf == IntPtr.Zero
                    ? null
                    : (FreePtr)Marshal.GetDelegateForFunctionPointer(pf, typeof(FreePtr));

                string rawDynamic = ExecuteSingle(query, freePtr, getErrorStr, deviceName, 1, timeoutMs, maxRetries, 250);
                string rawStatic = ExecuteSingle(query, freePtr, getErrorStr, deviceName, 0, timeoutMs, maxRetries, 250);

                return new[] { rawDynamic, rawStatic };
            }
            finally
            {
                FreeLibrary(h);
            }
        }
    }

    internal sealed class AgentConfig
    {
        public string serverUrl = "wss://umkt75n6060z2tku210s9r4q.sirdseaflower.com/ws/agent";
        public string token = "bgLqOo9bjk0YlxfTg1KfN10lmjVJqLz9";
        public string agentId = Environment.MachineName;
        public string device = "AUTO";
        public string driverDir = @"C:\Windows\System32\systemmonitor\bp5200";
        public bool showTrayIcon = true;
        public int reconnectSeconds = 5;
        public uint timeoutMs = 3000;
        public int retries = 2;
    }

    internal static class Program
    {
        private const string TaskName = "PantumBP5200MetricsAgent";
        private const string RunRegPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private static readonly string LogFile = Path.Combine(Path.GetTempPath(), "pantum_agent.log");

        private static void Log(string msg)
        {
            try
            {
                File.AppendAllText(LogFile, "[" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "] " + msg + Environment.NewLine, Encoding.UTF8);
            }
            catch { }
        }

        private static AgentConfig LoadConfig(string[] args)
        {
            var cfg = new AgentConfig();
            try
            {
                string exeDir = Path.GetDirectoryName(Application.ExecutablePath);
                string cfgPath = Path.Combine(exeDir, "agent.json");
                if (File.Exists(cfgPath))
                {
                    var js = new JavaScriptSerializer();
                    var map = js.Deserialize<Dictionary<string, object>>(File.ReadAllText(cfgPath, Encoding.UTF8));
                    if (map != null)
                    {
                        if (map.ContainsKey("serverUrl") && map["serverUrl"] != null) cfg.serverUrl = map["serverUrl"].ToString();
                        if (map.ContainsKey("token") && map["token"] != null) cfg.token = map["token"].ToString();
                        if (map.ContainsKey("agentId") && map["agentId"] != null && !string.IsNullOrWhiteSpace(map["agentId"].ToString())) cfg.agentId = map["agentId"].ToString();
                        if (map.ContainsKey("device") && map["device"] != null) cfg.device = map["device"].ToString();
                        if (map.ContainsKey("driverDir") && map["driverDir"] != null) cfg.driverDir = map["driverDir"].ToString();
                        if (map.ContainsKey("showTrayIcon") && map["showTrayIcon"] != null) cfg.showTrayIcon = Convert.ToBoolean(map["showTrayIcon"]);
                    }
                }
            }
            catch (Exception ex)
            {
                Log("Error leyendo agent.json: " + ex.Message);
            }

            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i].ToLowerInvariant();
                if ((a == "--server" || a == "-server") && i + 1 < args.Length) cfg.serverUrl = args[++i];
                else if ((a == "--token" || a == "-token") && i + 1 < args.Length) cfg.token = args[++i];
                else if ((a == "--device" || a == "-device") && i + 1 < args.Length) cfg.device = args[++i];
                else if ((a == "--driverdir" || a == "-driverdir") && i + 1 < args.Length) cfg.driverDir = args[++i];
                else if (a == "--no-tray" || a == "-notray") cfg.showTrayIcon = false;
            }

            return cfg;
        }

        private static string EnsureStartupRegistered(bool launchInstalledCopy)
        {
            string targetDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "PantumAgent");
            Directory.CreateDirectory(targetDir);
            string targetExe = Path.Combine(targetDir, "PantumAgent.exe");
            string currentExe = Application.ExecutablePath;

            if (!string.Equals(currentExe, targetExe, StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    File.Copy(currentExe, targetExe, true);
                    string localCfg = Path.Combine(Path.GetDirectoryName(currentExe), "agent.json");
                    if (File.Exists(localCfg))
                        File.Copy(localCfg, Path.Combine(targetDir, "agent.json"), true);
                }
                catch (Exception ex)
                {
                    Log("No se pudo copiar a LocalAppData (se usara ruta actual): " + ex.Message);
                    targetExe = currentExe;
                }
            }

            // Registrar en Aplicaciones de arranque del usuario actual (no requiere administrador)
            try
            {
                using (RegistryKey runKey = Registry.CurrentUser.OpenSubKey(RunRegPath, true))
                {
                    if (runKey != null)
                        runKey.SetValue(TaskName, "\"" + targetExe + "\"");
                }
            }
            catch (Exception ex)
            {
                Log("Error registrando en HKCU\\Run: " + ex.Message);
            }

            // Respaldo opcional en Programador de tareas
            try
            {
                RunSchtasks("/Create /F /SC ONLOGON /TN \"" + TaskName + "\" /TR \"\\\"" + targetExe + "\\\"\"");
            }
            catch { }

            if (launchInstalledCopy)
            {
                try
                {
                    Process.Start(new ProcessStartInfo(targetExe) { UseShellExecute = false });
                }
                catch (Exception ex)
                {
                    Log("Error iniciando copia instalada: " + ex.Message);
                }
            }

            return targetExe;
        }

        private static void InstallTask()
        {
            EnsureStartupRegistered(true);
        }

        private static void UninstallTask()
        {
            try
            {
                using (RegistryKey runKey = Registry.CurrentUser.OpenSubKey(RunRegPath, true))
                {
                    if (runKey != null && runKey.GetValue(TaskName) != null)
                        runKey.DeleteValue(TaskName, false);
                }
            }
            catch { }

            RunSchtasks("/End /TN \"" + TaskName + "\"");
            RunSchtasks("/Delete /F /TN \"" + TaskName + "\"");
        }

        private static void RunSchtasks(string arguments)
        {
            var psi = new ProcessStartInfo("schtasks.exe", arguments)
            {
                UseShellExecute = false,
                CreateNoWindow = true
            };
            using (var proc = Process.Start(psi))
            {
                if (proc != null) proc.WaitForExit(10000);
            }
        }

        [STAThread]
        private static void Main(string[] args)
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls;

            foreach (string a in args)
            {
                string low = a.ToLowerInvariant();
                if (low == "--install" || low == "-install")
                {
                    InstallTask();
                    return;
                }
                if (low == "--uninstall" || low == "-uninstall")
                {
                    UninstallTask();
                    return;
                }
            }

            AgentConfig cfg = LoadConfig(args);

            // Asegurar que quede registrado en Aplicaciones de arranque automaticamente
            EnsureStartupRegistered(false);

            bool createdNew;
            using (var mutex = new Mutex(true, "Global\\PantumBP5200MetricsAgent_" + cfg.agentId, out createdNew))
            {
                if (!createdNew) return;

                var cts = new CancellationTokenSource();
                Task.Run(() => RunWebSocketLoop(cfg, cts.Token));

                if (cfg.showTrayIcon)
                {
                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);

                    using (var tray = new NotifyIcon())
                    {
                        tray.Icon = SystemIcons.Application;
                        tray.Text = "Pantum Agent (" + cfg.agentId + ")";
                        tray.Visible = true;

                        var menu = new ContextMenuStrip();
                        var infoItem = menu.Items.Add("Equipo: " + cfg.agentId + " (" + cfg.device + ")");
                        infoItem.Enabled = false;
                        menu.Items.Add("-");
                        var installItem = menu.Items.Add("Activar inicio automatico");
                        installItem.Click += (s, e) => { try { InstallTask(); } catch (Exception ex) { Log("Install error: " + ex.Message); } };
                        var exitItem = menu.Items.Add("Detener agente");
                        exitItem.Click += (s, e) =>
                        {
                            cts.Cancel();
                            tray.Visible = false;
                            Application.ExitThread();
                        };

                        tray.ContextMenuStrip = menu;
                        Application.Run();
                    }
                }
                else
                {
                    cts.Token.WaitHandle.WaitOne();
                }
            }
        }

        private static readonly SemaphoreSlim SendLock = new SemaphoreSlim(1, 1);

        private static string DetectPantumUsbPort(string configuredDevice)
        {
            if (!string.IsNullOrWhiteSpace(configuredDevice) &&
                !string.Equals(configuredDevice, "AUTO", StringComparison.OrdinalIgnoreCase))
            {
                return configuredDevice;
            }

            try
            {
                using (RegistryKey printersKey = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\Print\Printers"))
                {
                    if (printersKey != null)
                    {
                        foreach (string printerName in printersKey.GetSubKeyNames())
                        {
                            using (RegistryKey pk = printersKey.OpenSubKey(printerName))
                            {
                                if (pk == null) continue;
                                string driver = Convert.ToString(pk.GetValue("Printer Driver") ?? "");
                                string port = Convert.ToString(pk.GetValue("Port") ?? "").Trim();
                                bool isPantum = printerName.IndexOf("Pantum", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                                printerName.IndexOf("BP5200", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                                driver.IndexOf("Pantum", StringComparison.OrdinalIgnoreCase) >= 0 ||
                                                driver.IndexOf("BP5200", StringComparison.OrdinalIgnoreCase) >= 0;
                                if (isPantum && port.StartsWith("USB", StringComparison.OrdinalIgnoreCase))
                                {
                                    Log("Puerto Pantum autodetectado: " + port + " (" + printerName + ")");
                                    return port;
                                }
                            }
                        }
                    }
                }
            }
            catch (Exception ex)
            {
                Log("Error autodetectando puerto USB: " + ex.Message);
            }

            return "USB001";
        }

        private static async Task SendJsonAsync(ClientWebSocket ws, object payload, CancellationToken ct)
        {
            var js = new JavaScriptSerializer();
            string json = js.Serialize(payload);
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            await SendLock.WaitAsync(ct).ConfigureAwait(false);
            try
            {
                if (ws.State == WebSocketState.Open)
                    await ws.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, ct).ConfigureAwait(false);
            }
            finally
            {
                SendLock.Release();
            }
        }

        private static async Task RunWebSocketLoop(AgentConfig cfg, CancellationToken ct)
        {
            var js = new JavaScriptSerializer();
            Log("Agente iniciado. ID=" + cfg.agentId + " Device=" + cfg.device + " Server=" + cfg.serverUrl);

            while (!ct.IsCancellationRequested)
            {
                using (var ws = new ClientWebSocket())
                {
                    try
                    {
                        ws.Options.KeepAliveInterval = TimeSpan.FromSeconds(25);
                        var ub = new UriBuilder(cfg.serverUrl);
                        if (!string.IsNullOrWhiteSpace(cfg.token))
                        {
                            string q = "token=" + Uri.EscapeDataString(cfg.token);
                            ub.Query = string.IsNullOrWhiteSpace(ub.Query) ? q : ub.Query.TrimStart('?') + "&" + q;
                        }

                        await ws.ConnectAsync(ub.Uri, ct).ConfigureAwait(false);
                        string resolvedDevice = DetectPantumUsbPort(cfg.device);
                        Log("Conectado al servidor. Puerto=" + resolvedDevice);

                        await SendJsonAsync(ws, new Dictionary<string, object>
                        {
                            { "type", "register" },
                            { "agentId", cfg.agentId },
                            { "hostname", Environment.MachineName },
                            { "user", Environment.UserName },
                            { "device", resolvedDevice }
                        }, ct).ConfigureAwait(false);

                        using (var connCts = CancellationTokenSource.CreateLinkedTokenSource(ct))
                        {
                            Task heartbeatTask = Task.Run(async () =>
                            {
                                while (!connCts.Token.IsCancellationRequested && ws.State == WebSocketState.Open)
                                {
                                    try
                                    {
                                        await Task.Delay(25000, connCts.Token).ConfigureAwait(false);
                                        if (ws.State == WebSocketState.Open)
                                        {
                                            await SendJsonAsync(ws, new Dictionary<string, object>
                                            {
                                                { "type", "heartbeat" }
                                            }, connCts.Token).ConfigureAwait(false);
                                        }
                                    }
                                    catch { break; }
                                }
                            }, connCts.Token);

                            byte[] buffer = new byte[8192];
                            while (!ct.IsCancellationRequested && ws.State == WebSocketState.Open)
                            {
                                using (var ms = new MemoryStream())
                                {
                                    WebSocketReceiveResult res;
                                    do
                                    {
                                        res = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), ct).ConfigureAwait(false);
                                        if (res.MessageType == WebSocketMessageType.Close) break;
                                        ms.Write(buffer, 0, res.Count);
                                    } while (!res.EndOfMessage);

                                    if (res.MessageType == WebSocketMessageType.Close) break;

                                    string text = Encoding.UTF8.GetString(ms.ToArray());
                                    if (string.IsNullOrWhiteSpace(text)) continue;

                                    Dictionary<string, object> msg = null;
                                    try { msg = js.Deserialize<Dictionary<string, object>>(text); } catch { }
                                    if (msg == null || !msg.ContainsKey("type")) continue;

                                    if (string.Equals(Convert.ToString(msg["type"]), "scan", StringComparison.OrdinalIgnoreCase))
                                    {
                                        string reqId = msg.ContainsKey("requestId") ? Convert.ToString(msg["requestId"]) : "";
                                        Log("Recibido scan (requestId=" + reqId + ")");

                                        var _ = Task.Run(async () =>
                                        {
                                            string currentPort = DetectPantumUsbPort(cfg.device);
                                            var reply = new Dictionary<string, object>
                                            {
                                                { "type", "scan_result" },
                                                { "requestId", reqId },
                                                { "device", currentPort }
                                            };

                                            try
                                            {
                                                var queryTask = Task.Run(() => PantumNative.QueryBoth(cfg.driverDir, currentPort, cfg.timeoutMs, cfg.retries));
                                                var completed = await Task.WhenAny(queryTask, Task.Delay(15000, connCts.Token)).ConfigureAwait(false);
                                                if (completed != queryTask)
                                                    throw new TimeoutException("La consulta USB a " + currentPort + " excedio 15 segundos.");

                                                string[] pair = await queryTask.ConfigureAwait(false);
                                                if (string.IsNullOrWhiteSpace(pair[0]) || string.IsNullOrWhiteSpace(pair[1]))
                                                    throw new Exception("La impresora no devolvio datos (revise que este encendida y en " + currentPort + ").");

                                                var localJs = new JavaScriptSerializer();
                                                reply["ok"] = true;
                                                reply["metrics"] = new Dictionary<string, object>
                                                {
                                                    { "dynamic", localJs.DeserializeObject(pair[0]) },
                                                    { "static", localJs.DeserializeObject(pair[1]) }
                                                };
                                            }
                                            catch (Exception ex)
                                            {
                                                reply["ok"] = false;
                                                reply["error"] = ex.Message;
                                                Log("Error en scan: " + ex.Message);
                                            }

                                            try { await SendJsonAsync(ws, reply, connCts.Token).ConfigureAwait(false); }
                                            catch { }
                                        }, connCts.Token);
                                    }
                                }
                            }

                            connCts.Cancel();
                        }
                    }
                    catch (OperationCanceledException)
                    {
                        break;
                    }
                    catch (Exception ex)
                    {
                        Log("Conexion interrumpida: " + ex.Message);
                    }
                }

                if (!ct.IsCancellationRequested)
                {
                    try { await Task.Delay(cfg.reconnectSeconds * 1000, ct).ConfigureAwait(false); }
                    catch (OperationCanceledException) { break; }
                }
            }
        }
    }
}
