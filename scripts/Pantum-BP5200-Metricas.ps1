#Requires -Version 5.1
<#
.SYNOPSIS
    Muestra metricas reales de una impresora Pantum conectada por USB
    (toner, tambor, paginas impresas, atascos, serie, firmware...).

.DESCRIPTION
    Reutiliza las DLL del Status Monitor de Pantum instalado en
    C:\Windows\System32\systemmonitor\bp5200 (libptcom.dll + module_2142.dll)
    y llama directamente a TL_USB_Filter_GetStatusInfo con:
      - QueryDynamic (1): estado, toner y tambor en tiempo real.
      - QueryStatic  (0): contadores de paginas, atascos, serie, firmware.

.PARAMETER Device
    Nombre del puerto USB del driver (por defecto USB001).

.PARAMETER DriverDir
    Ruta de la carpeta del Status Monitor que contiene libptcom.dll
    (por defecto C:\Windows\System32\systemmonitor\bp5200).

.PARAMETER TimeoutMs
    Tiempo maximo de espera por consulta en milisegundos (por defecto 3000).

.PARAMETER Retries
    Numero de reintentos ante errores transitorios de USB (Timeout=23 o DeviceOccupied=33).
    Por defecto 2.

.PARAMETER Json
    Devuelve el JSON combinado en lugar del reporte legible.

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Pantum-BP5200-Metricas.ps1

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\Pantum-BP5200-Metricas.ps1 -Device USB001 -Json
#>
[CmdletBinding()]
param(
    [string]$Device = 'USB001',
    [string]$DriverDir = 'C:\Windows\System32\systemmonitor\bp5200',
    [ValidateRange(500, 30000)]
    [uint32]$TimeoutMs = 3000,
    [ValidateRange(0, 10)]
    [int]$Retries = 2,
    [switch]$Json
)

$ErrorActionPreference = 'Stop'

$lib = Join-Path $DriverDir 'libptcom.dll'
if (-not (Test-Path -LiteralPath $lib)) {
    throw "No se encontro $lib. Instale el Status Monitor de Pantum o especifique -DriverDir."
}

if (-not ('PantumStatusClient' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PantumStatusClient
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
            catch
            {
                // Si falla la decodificacion, devolver solo el codigo numerico.
            }
        }
        return code.ToString();
    }

    private static string ExecuteSingleQuery(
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

            // Reintentar ante errores transitorios: 23 = Timeout, 33 = DeviceOccupied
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

    public static string[] QueryBoth(string libPath, string deviceName, uint timeoutMs, int maxRetries, int retryDelayMs)
    {
        IntPtr h = LoadLibraryExW(libPath, IntPtr.Zero, 0x8 /* LOAD_WITH_ALTERED_SEARCH_PATH */);
        if (h == IntPtr.Zero)
            throw new Exception("LoadLibraryEx fallo, error Win32 " + Marshal.GetLastWin32Error());

        try
        {
            string baseDir = System.IO.Path.GetDirectoryName(libPath);

            IntPtr pe = GetProcAddress(h, "PTCOM_GetErrorStr");
            GetErrorStr getErrorStr = pe == IntPtr.Zero
                ? null
                : (GetErrorStr)Marshal.GetDelegateForFunctionPointer(pe, typeof(GetErrorStr));

            // Log propio en TEMP para no mezclarlo con el del Status Monitor.
            IntPtr ps = GetProcAddress(h, "TL_SetLogFile");
            if (ps != IntPtr.Zero)
            {
                var setLog = (SetLog)Marshal.GetDelegateForFunctionPointer(ps, typeof(SetLog));
                setLog(System.IO.Path.Combine(System.IO.Path.GetTempPath(), "pantum_bp5200_metrics.log"), 1, 1);
            }

            // libptcom resuelve product_modules relativo al ejecutable host:
            // hay que pasarle la carpeta de modulos explicitamente.
            IntPtr pc = GetProcAddress(h, "TL_LoadProductCfgFile");
            if (pc == IntPtr.Zero)
                throw new Exception("No se encontro TL_LoadProductCfgFile");
            var loadCfg = (LoadCfg)Marshal.GetDelegateForFunctionPointer(pc, typeof(LoadCfg));
            int cfgRet = loadCfg(
                System.IO.Path.Combine(baseDir, "product.cfg"),
                System.IO.Path.Combine(baseDir, "product_modules"));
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

            string rawDynamic = ExecuteSingleQuery(query, freePtr, getErrorStr, deviceName, 1, timeoutMs, maxRetries, retryDelayMs);
            string rawStatic  = ExecuteSingleQuery(query, freePtr, getErrorStr, deviceName, 0, timeoutMs, maxRetries, retryDelayMs);

            return new string[] { rawDynamic, rawStatic };
        }
        finally
        {
            FreeLibrary(h);
        }
    }
}
'@
}

$results = [PantumStatusClient]::QueryBoth($lib, $Device, $TimeoutMs, $Retries, 250)
$rawDynamic = $results[0]
$rawStatic  = $results[1]

if ([string]::IsNullOrWhiteSpace($rawDynamic)) { throw "La impresora no devolvio datos dinamicos (revise que este encendida y en $Device)." }
if ([string]::IsNullOrWhiteSpace($rawStatic))  { throw "La impresora no devolvio datos estaticos (revise que este encendida y en $Device)." }

$dyn = $rawDynamic | ConvertFrom-Json
$sta = $rawStatic  | ConvertFrom-Json

if ($Json) {
    [pscustomobject]@{ dynamic = $dyn; static = $sta } | ConvertTo-Json -Depth 6
    return
}

$stateText = switch ([int]$dyn.printer_status) {
    1 { 'Reposo (Sleep)' }
    3 { 'Lista (Ready)' }
    4 { 'Ocupada (Busy)' }
    7 { 'Procesando trabajo (Doing)' }
    default { "Codigo $($dyn.printer_status)" }
}

$totalPages = [int]$sta.A4_letter_count + [int]$sta.legal_filio_count + [int]$sta.A5_count +
              [int]$sta.B5_exe_count + [int]$sta.B6_env_count + [int]$sta.other_count

"============================================================"
"  METRICAS PANTUM BP5200DW  (puerto $Device)"
"============================================================"
""
"[Estado en tiempo real - QueryDynamic]"
"  Estado             : $stateText"
"  Toner restante     : $($dyn.k_toner_remain) %"
"  Tambor restante    : $($dyn.durm_remain) %"
"  Trabajo en curso   : '$($dyn.job_owner)' (id $($dyn.job_id))"
"  Estado bandeja     : $($dyn.c_PaperBox_State)"
"  Sleep time         : $($dyn.sleep_time)"
""
"[Contadores - QueryStatic]"
"  Paginas impresas   : $totalPages"
"    A4 / Letter      : $($sta.A4_letter_count)"
"    Legal / Folio    : $($sta.legal_filio_count)"
"    A5               : $($sta.A5_count)"
"    B5 / Executive   : $($sta.B5_exe_count)"
"    B6 / Envelope    : $($sta.B6_env_count)"
"    Otro             : $($sta.other_count)"
"  Atascos de papel   : $($sta.jam_count)"
"  DrumLife           : $($sta.DrumLife)"
"  DrumCount          : $($sta.DrumCount)"
"  Cartucho (total)   : $($sta.Cartridge_TotilCount) paginas (nominal)"
"  Tambor (total)     : $($sta.DrumTotle_Count) paginas (nominal)"
""
"[Equipo]"
"  Numero de serie    : $($sta.serial_number)"
"  Firmware           : $($sta.firmware_version)"
"  Boot version       : $($sta.boot_version)"
"  Kernel version     : $($sta.kernerl_version)"
"  Engine version     : $($sta.engine_version)"
"  Fecha fabricacion  : $($sta.product_date)"
"  Lote               : $($sta.product_batch_number)"
"  Memoria tarjeta    : $($sta.card_memory_size)"
"  Bandejas           : $($sta.PaperBox_Num)"
"  Dynamic_Ver        : $($sta.Dynamic_Ver)"
"  S_Code             : $($sta.S_Code)"
"============================================================"
