namespace FalaHelper;

/// <summary>
/// fala-helper — a parte do Fala.AI que precisa falar com o Windows direto.
///
/// Três comandos, um processo:
///   hotkeys   fica vivo, escuta o teclado, escreve uma linha JSON por evento
///   paste     efêmero, envia Ctrl+V para a janela em foco
///   frontapp  efêmero, imprime o nome do aplicativo em foco
///
/// Só o `hotkeys` é de longa duração. Os outros dois sobem, fazem uma coisa e
/// saem — é por isso que a colagem continua funcionando mesmo se o processo de
/// atalhos tiver morrido.
/// </summary>
internal static class Program
{
    private static int Main(string[] args)
    {
        var command = args.Length > 0 ? args[0].ToLowerInvariant() : "";

        return command switch
        {
            "hotkeys" => RunHotkeys(args),
            "paste" => PasteCommand.Run(),
            "frontapp" => FrontAppCommand.Run(),
            _ => Usage()
        };
    }

    private static int RunHotkeys(string[] args)
    {
        using var emitter = new Emitter();
        var hotkeys = new HotkeysCommand(emitter, ValueOf(args, "--toggle="), ValueOf(args, "--ptt="));
        return hotkeys.Run();
    }

    private static string? ValueOf(string[] args, string prefix)
    {
        foreach (var arg in args)
        {
            if (arg.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            {
                return arg[prefix.Length..];
            }
        }
        return null;
    }

    private static int Usage()
    {
        // Vai para o stderr, não para o stdout: o stdout é o canal de eventos, e
        // sujá-lo com texto de ajuda faria o lado TS ver uma linha inválida.
        Console.Error.WriteLine("uso: fala-helper <hotkeys|paste|frontapp> [--toggle=...] [--ptt=...]");
        return 2;
    }
}
