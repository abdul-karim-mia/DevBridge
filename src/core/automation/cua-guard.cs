// Compiled Windows operator guard. No PowerShell/WPF runtime or remote content.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal sealed class CuaGuard : Form {
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] struct IoCounters {
        public ulong ReadOperationCount, WriteOperationCount, OtherOperationCount, ReadTransferCount, WriteTransferCount, OtherTransferCount;
    }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        public BasicLimits BasicLimitInformation;
        public IoCounters IoInfo;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }
    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int infoClass,ref ExtendedLimits limits,uint size);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll")] static extern bool TerminateJobObject(IntPtr job,uint exitCode);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool MoveFileEx(string existing,string destination,uint flags);
    [DllImport("user32.dll", SetLastError=true)] static extern bool RegisterHotKey(IntPtr hwnd,int id,uint modifiers,uint key);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hwnd,int id);
    [DllImport("user32.dll", SetLastError=true)] static extern bool SetWindowDisplayAffinity(IntPtr hwnd,uint affinity);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr hwnd,out uint affinity);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd,out Rect rect);
    [DllImport("user32.dll", SetLastError=true)] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr hwnd,uint msg,IntPtr wparam,IntPtr lparam);

    sealed class Request {
        public long seq {get;set;}
        public int epoch {get;set;}
        public int driverPid {get;set;}
        public long startedAt {get;set;}
        public bool active {get;set;}
        public string operation {get;set;}
        public string delivery {get;set;}
        public string[] recent {get;set;}
    }
    readonly string directory, executable, readyFile, requestFile, agentName;
    readonly Process parent;
    readonly int modifiers, guardPid;
    readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength=16384 };
    readonly Timer timer = new Timer { Interval=100 };
    readonly Stopwatch idle = Stopwatch.StartNew(), heartbeat = Stopwatch.StartNew();
    readonly Label title, action, history, agent, shortcut;
    readonly Button pause, stop;
    IntPtr job;
    Process driver;
    int driverPid, epoch;
    long seq=-1;
    string mode="running", error="";
    Request request;
    bool registered, affinity, dirty=true, cleaned;
    static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }

    CuaGuard(string dir,int parentPid,string exe,int mods) {
        directory=Path.GetFullPath(dir); executable=Path.GetFullPath(exe); modifiers=mods;
        if(mods!=3 && mods!=7) throw new ArgumentException("Invalid hotkey modifiers");
        readyFile=Path.Combine(directory,"ready.json"); requestFile=Path.Combine(directory,"request.json");
        parent=Process.GetProcessById(parentPid); var parentHandle=parent.Handle;
        guardPid=Process.GetCurrentProcess().Id;
        Text="DevBridge Cua Operator"; FormBorderStyle=FormBorderStyle.None; ShowInTaskbar=false; TopMost=true;
        StartPosition=FormStartPosition.Manual; ClientSize=new Size(366,226); BackColor=Color.FromArgb(27,30,37);
        ForeColor=Color.FromArgb(242,244,248); Font=new Font("Segoe UI",9);
        var area=Screen.PrimaryScreen.WorkingArea; Location=new Point(area.Right-Width-12,area.Top+12);
        var header=MakeLabel("DevBridge",12,8,170,22); header.Font=new Font(Font,FontStyle.Bold);
        agentName=Environment.GetEnvironmentVariable("DEVBRIDGE_CARD_AGENT");
        if(String.IsNullOrWhiteSpace(agentName)) agentName="AI agent";
        agent=MakeLabel("ComputerUse",170,8,184,22);
        agent.TextAlign=ContentAlignment.MiddleRight;
        header.MouseDown += Drag; agent.MouseDown += Drag;
        title=MakeLabel(agentName+" - Ready",12,34,342,23);
        action=MakeLabel("Idle",12,61,342,37);
        history=MakeLabel("",12,99,342,51); history.BackColor=Color.FromArgb(35,40,49);
        pause=MakeButton("Pause",12,156,166,30,Color.FromArgb(48,54,64));
        stop=MakeButton("Stop",188,156,166,30,Color.FromArgb(99,51,59));
        shortcut=MakeLabel(mods==7?"Emergency stop: Ctrl + Alt + Shift + Esc":"Emergency stop: Ctrl + Alt + Esc",12,190,342,25);
        shortcut.TextAlign=ContentAlignment.MiddleCenter;
        pause.Click += delegate { if(mode=="running") SetMode("paused"); else if(mode=="paused") SetMode("running"); };
        stop.Click += delegate { if(mode=="stopped") Close(); else SetMode("stopped"); };
        timer.Tick += delegate { Tick(); };
    }
    Label MakeLabel(string text,int x,int y,int w,int h) {
        var c=new Label {Text=text,Location=new Point(x,y),Size=new Size(w,h),AutoEllipsis=true,TextAlign=ContentAlignment.MiddleLeft};
        Controls.Add(c); return c;
    }
    Button MakeButton(string text,int x,int y,int w,int h,Color color) {
        // Use native push buttons for reliable Windows accessibility and click handling.
        var c=new Button {Text=text,Location=new Point(x,y),Size=new Size(w,h),FlatStyle=FlatStyle.System,TabStop=false};
        Controls.Add(c); return c;
    }
    void Drag(object sender, MouseEventArgs e) { if(e.Button==MouseButtons.Left){ ReleaseCapture(); SendMessage(Handle,0xA1,new IntPtr(2),IntPtr.Zero); } }
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams { get { var p=base.CreateParams; p.ExStyle|=0x08000000|0x80; return p; } }
    protected override void WndProc(ref Message m) {
        if(m.Msg==0x0312 && m.WParam.ToInt32()==9821) { SetMode("stopped"); return; }
        if(m.Msg==0x21) { m.Result=new IntPtr(3); return; } // MA_NOACTIVATE
        base.WndProc(ref m);
    }
    protected override void OnHandleCreated(EventArgs e) {
        base.OnHandleCreated(e);
        uint value;
        affinity=SetWindowDisplayAffinity(Handle,0x11) && GetWindowDisplayAffinity(Handle,out value) && value==0x11;
        registered=RegisterHotKey(Handle,9821,(uint)(modifiers|0x4000),0x1B);
        if(!affinity || !registered) { Cleanup(); throw new InvalidOperationException("Protected operator controls unavailable"); }
    }
    protected override void OnShown(EventArgs e) {
        base.OnShown(e);
        try { Publish(); timer.Start(); } catch { Cleanup(); Close(); }
    }
    protected override void OnLocationChanged(EventArgs e) { base.OnLocationChanged(e); dirty=true; }
    protected override void OnHandleDestroyed(EventArgs e) { Cleanup(); base.OnHandleDestroyed(e); }
    void Attach(Request next) {
        if(next.driverPid<=0) throw new InvalidOperationException("Invalid driver attachment");
        if(driverPid==next.driverPid) return;
        if(driverPid!=0) throw new InvalidOperationException("Unexpected replacement of live driver");
        var candidate=Process.GetProcessById(next.driverPid);
        IntPtr owned=IntPtr.Zero;
        try {
            if(candidate.HasExited || !String.Equals(candidate.MainModule.FileName,executable,StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Unexpected executable");
            var started=new DateTimeOffset(candidate.StartTime).ToUnixTimeMilliseconds();
            if(started<next.startedAt-2000 || started>next.startedAt+30000) throw new InvalidOperationException("Unexpected start time");
            owned=CreateJobObject(IntPtr.Zero,null);
            var limits=new ExtendedLimits(); limits.BasicLimitInformation.LimitFlags=0x2000;
            if(owned==IntPtr.Zero || !SetInformationJobObject(owned,9,ref limits,(uint)Marshal.SizeOf(typeof(ExtendedLimits))) || !AssignProcessToJobObject(owned,candidate.Handle)) throw new InvalidOperationException("Job ownership failed");
            job=owned; owned=IntPtr.Zero; driver=candidate; driverPid=next.driverPid;
        } catch { if(owned!=IntPtr.Zero) CloseHandle(owned); candidate.Dispose(); throw; }
    }
    void Drop() {
        if(job!=IntPtr.Zero) { TerminateJobObject(job,1); CloseHandle(job); job=IntPtr.Zero; }
        if(driver!=null) { driver.Dispose(); driver=null; }
        driverPid=0;
    }
    void AcknowledgeCleanShutdown() {
        // An unowned startup process must never earn a clean receipt.
        if(driver==null || job==IntPtr.Zero) return;
        if(!TerminateJobObject(job,1) || !driver.WaitForExit(1500)) return;
        Drop();
        string id=Environment.GetEnvironmentVariable("DEVBRIDGE_CUA_AUTHORIZATION_ID");
        if(!String.IsNullOrEmpty(id)) {
            Guid parsed;
            if(!Guid.TryParseExact(id,"D",out parsed) || parsed.ToString("D")!=id) throw new IOException("Invalid authorization identity");
            string parentDir=Directory.GetParent(directory).FullName;
            if(File.ReadAllText(Path.Combine(parentDir,"authorization-armed"))!=id) throw new IOException("Authorization identity changed");
            string receipt=Path.Combine(parentDir,"authorization-clean");
            string temp=Path.Combine(directory,"authorization-clean.tmp");
            using(var file=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                byte[] bytes=Encoding.UTF8.GetBytes(id); file.Write(bytes,0,bytes.Length); file.Flush(true);
            }
            if(!MoveFileEx(temp,receipt,9)) throw new IOException("Cannot commit clean shutdown receipt");
        }
        File.WriteAllText(Path.Combine(directory,"shutdown-clean"),"1");
    }
    void Publish() {
        Rect r; if(!GetWindowRect(Handle,out r)) throw new InvalidOperationException("Window geometry unavailable");
        var payload=new {guardPid=guardPid,hwnd=Handle.ToInt64(),driverPid=driverPid,mode=mode,epoch=epoch,seq=seq,visible=IsWindowVisible(Handle),hotkey=registered,affinity=affinity,error=error,at=Now(),rect=new[]{r.Left,r.Top,r.Right,r.Bottom}};
        string tmp=readyFile+"."+guardPid+".tmp";
        File.WriteAllText(tmp,json.Serialize(payload),new UTF8Encoding(false));
        // A concurrent local status reader can briefly hold the destination open.
        // Bound the retry; a persistent failure still stops the owned driver.
        bool moved=false;
        for(int i=0;i<5;i++) {
            if(MoveFileEx(tmp,readyFile,9)) { moved=true; break; }
            int code=Marshal.GetLastWin32Error();
            if(code!=32 && code!=33 && code!=5) break;
            System.Threading.Thread.Sleep(10);
        }
        if(!moved) throw new IOException("Cannot publish readiness");
        heartbeat.Restart(); dirty=false;
    }
    void Display(bool show) { if(show!=Visible){ if(show) Show(); else Hide(); dirty=true; } }
    void SetMode(string next) {
        if(mode=="stopped") return;
        mode=next; epoch++; seq=-1; request=null; idle.Restart(); dirty=true;
        try { Display(true); UpdateCard(); Publish(); } catch {} finally { Drop(); }
        dirty=true;
        try { Publish(); } catch { Cleanup(); Close(); }
        UpdateCard();
    }
    void UpdateCard() {
        bool active=request!=null && request.active;
        if(mode=="paused") { title.Text=agentName+" - Paused"; title.ForeColor=Color.Orange; action.Text="Control ended. Resume starts a fresh engine session."; pause.Text="Resume"; pause.Enabled=true; stop.Text="Stop"; }
        else if(mode=="stopped") { title.Text=agentName+" - Stopped"; title.ForeColor=Color.IndianRed; action.Text=error!=""?"Safety stop. Reauthorize locally in DevBridge.":"No further actions until you reauthorize locally."; pause.Enabled=false; stop.Text="Close"; }
        else { title.Text=agentName+(active?(request.delivery=="foreground"?" - Foreground":" - Background"):" - Ready"); title.ForeColor=active&&request.delivery=="foreground"?Color.Orange:Color.LightSkyBlue; action.Text=active?request.operation:"Idle"; pause.Text="Pause"; pause.Enabled=true; stop.Text="Stop"; }
        history.Text=request!=null && request.recent!=null?String.Join(Environment.NewLine,request.recent):"";
    }
    void Tick() {
        try {
            if(parent.HasExited || !Directory.Exists(directory)) { Close(); return; }
            if(driver!=null && driver.HasExited && mode=="running") SetMode("stopped");
            Request next=null;
            if(File.Exists(requestFile)) {
                try { using(var f=new FileStream(requestFile,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete)) { if(f.Length>16384) throw new IOException(); using(var rd=new StreamReader(f)) next=json.Deserialize<Request>(rd.ReadToEnd()); } } catch(IOException) {} catch(ArgumentException) {} catch(InvalidOperationException) {}
            }
            if(next!=null && mode=="running" && next.epoch==epoch && next.seq>seq) {
                Attach(next); request=next; seq=next.seq; idle.Restart(); dirty=true; UpdateCard();
            }
            if(File.Exists(Path.Combine(directory,"shutdown-request"))) {
                if(mode=="running" && (request==null || !request.active)) {
                    AcknowledgeCleanShutdown();
                }
                Close(); return;
            }
            Display(mode!="running" || (request!=null && request.active) || idle.ElapsedMilliseconds<15000);
            if(dirty || heartbeat.ElapsedMilliseconds>=1000) Publish();
        } catch {
            error="Operator control failure"; SetMode("stopped"); Drop();
            try { Publish(); } catch { Cleanup(); Close(); }
        }
    }
    void Cleanup() {
        if(cleaned) return; cleaned=true; timer.Stop(); Drop();
        if(registered && IsHandleCreated) UnregisterHotKey(Handle,9821);
        parent.Dispose();
    }
    protected override void OnFormClosed(FormClosedEventArgs e) { Cleanup(); base.OnFormClosed(e); }
    [STAThread] static int Main(string[] args) {
        if(args.Length!=4) return 2;
        try { if(!SetProcessDpiAwarenessContext(new IntPtr(-4))) return 3;
            Application.SetUnhandledExceptionMode(UnhandledExceptionMode.ThrowException);
            Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
            using(var form=new CuaGuard(args[0],Int32.Parse(args[1]),args[2],Int32.Parse(args[3]))) { try { Application.Run(form); } finally { form.Cleanup(); } } return 0;
        } catch { return 1; }
    }
}
