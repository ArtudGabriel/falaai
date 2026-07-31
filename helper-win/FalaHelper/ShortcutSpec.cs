namespace FalaHelper;

/// <summary>
/// Combinação de teclas, escrita como "ctrl+shift+space".
///
/// A tabela é por POSIÇÃO FÍSICA, não por caractere impresso. Num teclado ABNT2 a
/// tecla à direita do L produz "ç"; num americano, ponto e vírgula. Mapear por
/// caractere faria o mesmo atalho cair em lugares diferentes conforme o layout —
/// e o usuário configuraria uma tecla e outra dispararia.
/// </summary>
internal sealed record ShortcutSpec(uint VirtualKey, ModifierSet Modifiers, bool IsModifierOnly)
{
    /// <summary>
    /// Interpreta a especificação. Devolve null quando não dá para entender —
    /// nunca lança: uma configuração ruim não pode impedir o helper de subir com
    /// o outro atalho.
    /// </summary>
    internal static ShortcutSpec? Parse(string? spec)
    {
        if (string.IsNullOrWhiteSpace(spec)) return null;

        var parts = spec.ToLowerInvariant()
            .Split('+', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (parts.Length == 0) return null;

        var modifiers = ModifierSet.None;
        uint key = 0;

        foreach (var part in parts)
        {
            var asModifier = ParseModifier(part);
            if (asModifier != ModifierSet.None)
            {
                modifiers |= asModifier;
                continue;
            }

            // Duas teclas de ação na mesma combinação não existe.
            if (key != 0) return null;

            var asKey = ParseKey(part);
            if (asKey == 0) return null;
            key = asKey;
        }

        // Push-to-talk é sempre UM modificador segurado, sem tecla de ação.
        if (key == 0) return new ShortcutSpec(0, modifiers, IsModifierOnly: true);

        return new ShortcutSpec(key, modifiers, IsModifierOnly: false);
    }

    private static ModifierSet ParseModifier(string part) => part switch
    {
        "ctrl" or "control" => ModifierSet.Ctrl,
        "shift" => ModifierSet.Shift,
        "alt" => ModifierSet.Alt,
        "win" or "meta" or "super" => ModifierSet.Win,
        _ => ModifierSet.None
    };

    private static uint ParseKey(string part)
    {
        if (part.Length == 1)
        {
            var c = char.ToUpperInvariant(part[0]);
            if (c is >= 'A' and <= 'Z') return c;
            if (c is >= '0' and <= '9') return c;
        }

        if (part.Length is 2 or 3 && part[0] == 'f' && int.TryParse(part[1..], out var n) && n is >= 1 and <= 24)
        {
            return (uint)(0x70 + n - 1); // VK_F1 = 0x70
        }

        return part switch
        {
            "space" or "espaco" or "espaço" => 0x20,
            "enter" or "return" => 0x0D,
            "tab" => 0x09,
            "escape" or "esc" => 0x1B,
            "backspace" => 0x08,
            "insert" => 0x2D,
            "delete" or "del" => 0x2E,
            "home" => 0x24,
            "end" => 0x23,
            "pageup" => 0x21,
            "pagedown" => 0x22,
            "up" => 0x26,
            "down" => 0x28,
            "left" => 0x25,
            "right" => 0x27,
            // Teclas OEM nomeadas pela POSIÇÃO, não pelo que imprimem.
            "oem1" => 0xBA,   // à direita do L
            "oem2" => 0xBF,   // à esquerda do shift direito
            "oem3" => 0xC0,   // acima do Tab
            "oemplus" => 0xBB,
            "oemminus" => 0xBD,
            "oemcomma" => 0xBC,
            "oemperiod" => 0xBE,
            _ => 0
        };
    }
}

[Flags]
internal enum ModifierSet
{
    None = 0,
    Ctrl = 1,
    Shift = 2,
    Alt = 4,
    Win = 8
}

internal static class ModifierKeys
{
    internal const uint VK_LCONTROL = 0xA2;
    internal const uint VK_RCONTROL = 0xA3;
    internal const uint VK_LSHIFT = 0xA0;
    internal const uint VK_RSHIFT = 0xA1;
    internal const uint VK_LMENU = 0xA4;   // Alt esquerdo
    internal const uint VK_RMENU = 0xA5;   // Alt direito — e o AltGr do ABNT2
    internal const uint VK_LWIN = 0x5B;
    internal const uint VK_RWIN = 0x5C;
    internal const uint VK_CONTROL = 0x11;
    internal const uint VK_SHIFT = 0x10;
    internal const uint VK_MENU = 0x12;

    /// <summary>
    /// True para qualquer tecla que seja SÓ modificador.
    ///
    /// Existe porque o push-to-talk não pode ser abortado por outro modificador.
    /// No teclado ABNT2 o AltGr é o Alt direito, e o Windows injeta um Ctrl
    /// esquerdo junto com ele — sem esta checagem, segurar AltGr para falar
    /// cancelaria a própria gravação no instante em que ela começa.
    /// </summary>
    internal static bool IsModifier(uint vk) =>
        vk is VK_LCONTROL or VK_RCONTROL or VK_LSHIFT or VK_RSHIFT
           or VK_LMENU or VK_RMENU or VK_LWIN or VK_RWIN
           or VK_CONTROL or VK_SHIFT or VK_MENU;

    internal static ModifierSet ToFlag(uint vk) => vk switch
    {
        VK_LCONTROL or VK_RCONTROL or VK_CONTROL => ModifierSet.Ctrl,
        VK_LSHIFT or VK_RSHIFT or VK_SHIFT => ModifierSet.Shift,
        VK_LMENU or VK_RMENU or VK_MENU => ModifierSet.Alt,
        VK_LWIN or VK_RWIN => ModifierSet.Win,
        _ => ModifierSet.None
    };
}
