using System.Runtime.InteropServices;

namespace FalaHelper;

/// <summary>
/// Instala o hook global de teclado e traduz teclas em eventos.
/// </summary>
internal sealed class HotkeysCommand
{
    private readonly Emitter _emitter;
    private readonly ShortcutSpec? _toggle;
    private readonly ShortcutSpec? _pushToTalk;

    private ModifierSet _held = ModifierSet.None;
    private bool _pttActive;
    private bool _recording;

    // O delegate precisa ficar VIVO enquanto o hook existir. Sem este campo o
    // coletor de lixo o recolhe, e o Windows passa a chamar um ponteiro morto —
    // o processo morre com uma violação de acesso, sem mensagem útil.
    private Native.HookProc? _keep;
    private IntPtr _hook = IntPtr.Zero;

    internal HotkeysCommand(Emitter emitter, string? toggleSpec, string? pttSpec)
    {
        _emitter = emitter;
        _toggle = ShortcutSpec.Parse(toggleSpec);
        _pushToTalk = ShortcutSpec.Parse(pttSpec);
    }

    internal int Run()
    {
        _keep = Callback;
        _hook = Native.SetWindowsHookEx(Native.WH_KEYBOARD_LL, _keep, Native.GetModuleHandle(null), 0);

        if (_hook == IntPtr.Zero)
        {
            // Acontece com outro app de captura de teclado no caminho, ou com
            // política de grupo bloqueando. O app precisa saber para avisar em
            // vez de ficar aberto sem responder a nada.
            _emitter.Emit("no_permission");
            return 1;
        }

        _emitter.Emit("ready");

        // O stdin é o canal de volta: "state on" / "state off". Numa thread
        // própria porque o laço de mensagens abaixo é bloqueante.
        var stdin = new Thread(ReadCommands) { IsBackground = true, Name = "fala-helper-stdin" };
        stdin.Start();

        // Sem bombear mensagens, o hook é instalado e NUNCA é chamado.
        while (Native.GetMessage(out var msg, IntPtr.Zero, 0, 0) > 0)
        {
            Native.TranslateMessage(ref msg);
            Native.DispatchMessage(ref msg);
        }

        Native.UnhookWindowsHookEx(_hook);
        return 0;
    }

    private void ReadCommands()
    {
        string? line;
        while ((line = Console.In.ReadLine()) != null)
        {
            var trimmed = line.Trim();
            if (trimmed == "state on") _recording = true;
            else if (trimmed == "state off") { _recording = false; _pttActive = false; }
        }
        // O Electron fechou o stdin: encerra o laço de mensagens.
        Environment.Exit(0);
    }

    private IntPtr Callback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        // Tudo aqui dentro precisa ser curto. Ver o comentário do Emitter.
        if (nCode < 0) return Native.CallNextHookEx(_hook, nCode, wParam, lParam);

        try { Handle(wParam.ToInt32(), Marshal.PtrToStructure<Native.KBDLLHOOKSTRUCT>(lParam)); }
        catch { /* nada pode escapar deste callback */ }

        // NUNCA engolimos a tecla. O Fala.AI observa o teclado, não o sequestra:
        // devolver "tratado" faria o atalho parar de funcionar no app de baixo.
        return Native.CallNextHookEx(_hook, nCode, wParam, lParam);
    }

    private void Handle(int message, Native.KBDLLHOOKSTRUCT info)
    {
        // Evento injetado por software é ignorado. Sem isto, o nosso próprio
        // Ctrl+V da colagem dispararia o atalho de volta.
        if ((info.flags & Native.LLKHF_INJECTED) != 0) return;

        var isDown = message is Native.WM_KEYDOWN or Native.WM_SYSKEYDOWN;
        var isUp = message is Native.WM_KEYUP or Native.WM_SYSKEYUP;
        if (!isDown && !isUp) return;

        var vk = info.vkCode;
        var isModifier = ModifierKeys.IsModifier(vk);

        if (isModifier)
        {
            var flag = ModifierKeys.ToFlag(vk);
            if (isDown) _held |= flag; else _held &= ~flag;

            HandlePushToTalk(vk, isDown);
            return;
        }

        if (isDown) HandleActionKey(vk);
    }

    private void HandlePushToTalk(uint vk, bool isDown)
    {
        if (_pushToTalk is not { IsModifierOnly: true } ptt) return;

        // A combinação de PTT é comparada pelo conjunto de modificadores
        // segurados, não pela tecla individual: "ctrl+alt" só vale com os dois.
        var matches = (_held & ptt.Modifiers) == ptt.Modifiers;

        if (isDown && matches && !_pttActive)
        {
            _pttActive = true;
            _emitter.Emit("ptt_down");
            return;
        }

        if (!isDown && _pttActive && !matches)
        {
            _pttActive = false;
            _emitter.Emit("ptt_up");
        }
    }

    private void HandleActionKey(uint vk)
    {
        // Esc cancela, mas SÓ durante a gravação. Fora dela, interceptar Esc
        // roubaria a tecla de todo aplicativo aberto.
        if (vk == 0x1B && _recording && _held == ModifierSet.None)
        {
            _emitter.Emit("escape");
            return;
        }

        if (_toggle is { IsModifierOnly: false } toggle
            && vk == toggle.VirtualKey
            && _held == toggle.Modifiers)
        {
            _emitter.Emit("toggle");
            return;
        }

        // Tecla de AÇÃO durante o push-to-talk aborta a gravação: a pessoa
        // começou a digitar, não a falar.
        //
        // Modificador NÃO chega aqui, e é de propósito. No ABNT2 o AltGr é o Alt
        // direito e o Windows injeta um Ctrl esquerdo junto — se modificador
        // abortasse, segurar AltGr para falar cancelaria a própria gravação no
        // instante em que ela começa.
        if (_pttActive)
        {
            _pttActive = false;
            _emitter.Emit("ptt_abort");
        }
    }
}
