using System.Collections.Concurrent;

namespace FalaHelper;

/// <summary>
/// Escreve os eventos no stdout SEM BLOQUEAR quem chamou.
///
/// ISTO É A RESTRIÇÃO MAIS DURA DO HELPER.
///
/// O callback de um hook de baixo nível precisa retornar em menos de
/// ~300 ms (LowLevelHooksTimeout, no registro do Windows). Estourar esse prazo faz
/// o Windows DESREGISTRAR o hook — em silêncio, sem erro, sem evento. Os atalhos
/// simplesmente param de funcionar e nada no app percebe.
///
/// Escrever direto no stdout de dentro do callback é o caminho mais curto para
/// isso: se ninguém estiver drenando o cano do outro lado, o `Console.Out.Write`
/// BLOQUEIA até haver espaço no buffer. Com o app ocupado, um único evento pode
/// segurar o callback por mais tempo que o prazo inteiro.
///
/// Aqui o callback só enfileira — operação que não bloqueia — e uma thread
/// separada faz o I/O. Se o cano entupir, quem espera é a thread de escrita, e o
/// hook continua vivo.
/// </summary>
internal sealed class Emitter : IDisposable
{
    private readonly BlockingCollection<string> _queue = new(new ConcurrentQueue<string>());
    private readonly Thread _writer;

    internal Emitter()
    {
        _writer = new Thread(Drain)
        {
            // Background: se o processo principal terminar, esta thread não pode
            // manter o helper vivo esperando escrever.
            IsBackground = true,
            Name = "fala-helper-stdout"
        };
        _writer.Start();
    }

    /// <summary>Enfileira um evento. Seguro de chamar de dentro do hook.</summary>
    internal void Emit(string name)
    {
        // `TryAdd` e não `Add`: numa fila já encerrada, `Add` lança — e uma
        // exceção dentro do callback do hook derruba o processo.
        try { _queue.TryAdd($"{{\"event\":\"{name}\"}}"); }
        catch (ObjectDisposedException) { /* encerrando */ }
        catch (InvalidOperationException) { /* fila fechada */ }
    }

    private void Drain()
    {
        try
        {
            foreach (var line in _queue.GetConsumingEnumerable())
            {
                Console.Out.Write(line);
                Console.Out.Write('\n');
                // Flush explícito a cada linha: o contrato é UMA LINHA POR EVENTO,
                // e o buffer padrão seguraria os primeiros eventos até encher.
                // Num ditado curto isso significaria o app não ver nada.
                Console.Out.Flush();
            }
        }
        catch (IOException)
        {
            // O outro lado fechou o cano — o Electron encerrou. Sair calado é o
            // certo: não há para quem reportar.
        }
    }

    public void Dispose()
    {
        _queue.CompleteAdding();
        // Espera limitada: o processo está saindo de qualquer forma, e travar no
        // encerramento é pior que perder o último evento.
        _writer.Join(TimeSpan.FromMilliseconds(500));
        _queue.Dispose();
    }
}
