using System.Diagnostics;

namespace FalaHelper;

/// <summary>
/// Nome do aplicativo em foco, para o histórico registrar onde o ditado caiu.
///
/// É informação de conveniência, não de funcionamento: se falhar, o ditado
/// acontece igual e o histórico só fica sem o destino. Por isso todo caminho de
/// erro devolve string vazia em vez de código de falha.
/// </summary>
internal static class FrontAppCommand
{
    internal static int Run()
    {
        Console.Out.Write(Detect());
        Console.Out.Flush();
        return 0;
    }

    private static string Detect()
    {
        try
        {
            var window = Native.GetForegroundWindow();
            if (window == IntPtr.Zero) return "";

            Native.GetWindowThreadProcessId(window, out var pid);
            if (pid == 0) return "";

            using var process = Process.GetProcessById((int)pid);
            return process.ProcessName;
        }
        catch
        {
            // Processo que morreu entre a leitura do pid e a consulta, ou sem
            // permissão para inspecionar. Nada disso vale interromper um ditado.
            return "";
        }
    }
}
