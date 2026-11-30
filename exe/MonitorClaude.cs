// MonitorClaude.exe: abre o widget dos chats do Claude Code (widget.ps1) dentro deste processo.
// Assim a janela pertence ao exe: aparece na barra de tarefas com o icone do claudezinho e pode ser fixada.
// Se o widget ja estiver aberto, so avisa ele para aparecer (evento Local\ClaudeChatWidgetShow) e sai.
// Compilar: exe\build.ps1
using System;
using System.IO;
using System.Management.Automation;
using System.Management.Automation.Runspaces;
using System.Runtime.InteropServices;
using System.Threading;

[assembly: System.Reflection.AssemblyTitle("Monitor do Claude")]
[assembly: System.Reflection.AssemblyProduct("Monitor do Claude")]
[assembly: System.Reflection.AssemblyVersion("1.0.0.0")]

static class Program
{
    // sem AppUserModelID proprio: o Windows agrupa pelo caminho do exe, entao o icone fixado na barra
    // de tarefas e a janela aberta ficam no mesmo botao
    [STAThread]
    static int Main(string[] args)
    {
        // ja aberto: traz para a frente e sai
        EventWaitHandle show;
        if (EventWaitHandle.TryOpenExisting(@"Local\ClaudeChatWidgetShow", out show))
        {
            show.Set();
            show.Dispose();
            return 0;
        }

        string dir = AppDomain.CurrentDomain.BaseDirectory;
        string script = Path.GetFullPath(Path.Combine(dir, "..", "widget.ps1"));
        if (!File.Exists(script)) script = Path.Combine(dir, "widget.ps1");
        string log = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "claude-chat-widget.log");

        try
        {
            // CreateDefault2: carrega os modulos so quando usados (o CreateDefault carregava tudo e dobrava a abertura)
            var iss = InitialSessionState.CreateDefault2();
            iss.ExecutionPolicy = Microsoft.PowerShell.ExecutionPolicy.Bypass;
            using (var rs = RunspaceFactory.CreateRunspace(iss))
            {
                rs.ApartmentState = ApartmentState.STA;
                rs.ThreadOptions = PSThreadOptions.UseCurrentThread;
                rs.Open();
                using (var ps = PowerShell.Create())
                {
                    ps.Runspace = rs;
                    ps.AddCommand(script);
                    for (int i = 0; i < args.Length; i++)
                    {
                        if (args[i].StartsWith("-") && i + 1 < args.Length && !args[i + 1].StartsWith("-")) { ps.AddParameter(args[i].Substring(1), args[i + 1]); i++; }
                        else if (args[i].StartsWith("-")) ps.AddParameter(args[i].Substring(1));
                    }
                    ps.Invoke();
                    if (ps.HadErrors)
                    {
                        using (var w = new StreamWriter(log, true))
                            foreach (var e in ps.Streams.Error) w.WriteLine(DateTime.Now.ToString("s") + " " + e);
                    }
                }
            }
            return 0;
        }
        catch (Exception ex)
        {
            try { File.AppendAllText(log, DateTime.Now.ToString("s") + " " + ex + Environment.NewLine); } catch { }
            System.Windows.Forms.MessageBox.Show("Nao consegui abrir o monitor dos chats.\n\n" + ex.Message + "\n\nDetalhes em " + log, "Monitor do Claude");
            return 1;
        }
    }
}
