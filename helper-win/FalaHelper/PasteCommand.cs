namespace FalaHelper;

/// <summary>
/// Envia Ctrl+V para a janela em foco.
///
/// O texto já está na área de transferência — quem o coloca lá é o Electron, que
/// tem API para isso e sabe restaurar o conteúdo anterior. Aqui só se pressiona a
/// combinação, que é o que o Electron não consegue fazer para uma janela de outro
/// processo.
/// </summary>
internal static class PasteCommand
{
    private const ushort VK_CONTROL = 0x11;
    private const ushort VK_V = 0x56;

    internal static int Run()
    {
        var inputs = new[]
        {
            Key(VK_CONTROL, down: true),
            Key(VK_V, down: true),
            Key(VK_V, down: false),
            Key(VK_CONTROL, down: false)
        };

        var sent = Native.SendInput((uint)inputs.Length, inputs, System.Runtime.InteropServices.Marshal.SizeOf<Native.INPUT>());

        if (sent != inputs.Length)
        {
            // A causa quase sempre é UIPI: um processo sem elevação não consegue
            // enviar entrada para uma janela elevada. Não há contorno sem rodar o
            // app como administrador, o que seria pior.
            //
            // O código de saída != 0 é o contrato: o lado TS trata como "não
            // colou" e mostra o texto na tela com o botão de copiar, para o
            // ditado não se perder.
            Console.Error.WriteLine(
                "não consegui enviar as teclas: a janela em foco provavelmente roda como administrador");
            return 1;
        }

        return 0;
    }

    private static Native.INPUT Key(ushort vk, bool down) => new()
    {
        type = Native.INPUT_KEYBOARD,
        u = new Native.INPUTUNION
        {
            ki = new Native.KEYBDINPUT
            {
                wVk = vk,
                wScan = 0,
                dwFlags = down ? 0 : Native.KEYEVENTF_KEYUP,
                time = 0,
                dwExtraInfo = IntPtr.Zero
            }
        }
    };
}
