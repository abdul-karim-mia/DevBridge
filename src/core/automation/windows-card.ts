/** Windows-only presentation patch for the exact reviewed Zavora 7.8.0 script.
 * Keep the upstream control protocol, emergency latch, process checks and capture exclusion. */
import { createHash, randomUUID } from 'node:crypto';
import { lstat, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import type { InstalledEngine } from './installer';

const upstreamDigest = 'e52e54cbf04f29e8fc4a7f9e5bbf55504571786cfa615ce795d0d478022f8e1b';
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const bom = Buffer.from([0xef, 0xbb, 0xbf]);
export const windowsCardLayout = `<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation"
        xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml"
        Width="366" Height="226" SizeToContent="Manual"
        WindowStyle="None" ResizeMode="NoResize" AllowsTransparency="True"
        Background="Transparent" ShowInTaskbar="False" ShowActivated="False"
        Topmost="True" WindowStartupLocation="Manual" FontFamily="Segoe UI">
 <Window.Resources>
  <Style TargetType="Button">
   <Setter Property="Foreground" Value="#F2F4F8"/><Setter Property="Background" Value="#303640"/>
   <Setter Property="BorderThickness" Value="0"/><Setter Property="FontSize" Value="12"/>
   <Setter Property="Padding" Value="12,5"/><Setter Property="Cursor" Value="Hand"/>
   <Setter Property="Template"><Setter.Value><ControlTemplate TargetType="Button">
    <Border x:Name="ButtonSurface" CornerRadius="6" Background="{TemplateBinding Background}" Padding="{TemplateBinding Padding}">
     <ContentPresenter HorizontalAlignment="Center" VerticalAlignment="Center"/>
    </Border>
    <ControlTemplate.Triggers>
     <Trigger Property="IsMouseOver" Value="True"><Setter TargetName="ButtonSurface" Property="Opacity" Value="0.82"/></Trigger>
     <Trigger Property="IsPressed" Value="True"><Setter TargetName="ButtonSurface" Property="Opacity" Value="0.65"/></Trigger>
     <Trigger Property="IsEnabled" Value="False"><Setter TargetName="ButtonSurface" Property="Opacity" Value="0.4"/></Trigger>
    </ControlTemplate.Triggers>
   </ControlTemplate></Setter.Value></Setter>
  </Style>
 </Window.Resources>
 <Border x:Name="Outer" Margin="8" CornerRadius="12" Background="#F91B1E25" BorderBrush="#414753" BorderThickness="1">
  <Border.Effect><DropShadowEffect BlurRadius="14" ShadowDepth="2" Opacity="0.3" Color="#000000"/></Border.Effect>
  <Grid Margin="12,10,12,10">
   <Grid.RowDefinitions>
    <RowDefinition Height="25"/><RowDefinition Height="22"/><RowDefinition Height="34"/>
    <RowDefinition Height="*"/><RowDefinition Height="34"/><RowDefinition Height="18"/>
   </Grid.RowDefinitions>
   <Grid Grid.Row="0" x:Name="Header" Cursor="SizeAll">
    <Grid.ColumnDefinitions><ColumnDefinition Width="Auto"/><ColumnDefinition Width="*"/><ColumnDefinition Width="132"/></Grid.ColumnDefinitions>
    <Path Width="18" Height="18" Stretch="Uniform" Stroke="#A5BFFF" StrokeThickness="2.7" StrokeStartLineCap="Round" StrokeEndLineCap="Round" Data="M3 18 V8 M21 18 V8 M3 12 H21 M7 12 V8 A5 5 0 0 1 17 8 V12 M7 12 V18 M17 12 V18" VerticalAlignment="Center"/>
    <TextBlock Grid.Column="1" Margin="8,0,0,0" Text="DevBridge" Foreground="#F2F4F8" FontSize="13" FontWeight="SemiBold" VerticalAlignment="Center"/>
    <TextBlock Grid.Column="2" x:Name="AgentName" Text="AI agent" Foreground="#B4BECE" FontSize="11" TextAlignment="Right" TextTrimming="CharacterEllipsis" VerticalAlignment="Center"/>
   </Grid>
   <StackPanel Orientation="Horizontal" Grid.Row="1">
    <Ellipse x:Name="Dot" Width="8" Height="8" Fill="#60A5FA" Margin="0,0,7,0" VerticalAlignment="Center"/>
    <TextBlock x:Name="Title" FontSize="12" FontWeight="SemiBold" Foreground="#F2F4F8" VerticalAlignment="Center" Text="Desktop control"/>
   </StackPanel>
   <TextBlock x:Name="Action" Grid.Row="2" Foreground="#D3DAE5" FontSize="11" TextWrapping="Wrap" TextTrimming="CharacterEllipsis" Text="Idle"/>
   <Border Grid.Row="3" CornerRadius="6" Background="#232831" Padding="8,4" Margin="0,0,0,4">
    <StackPanel>
     <TextBlock x:Name="Recent0" FontSize="11" Foreground="#A5AFBF" TextTrimming="CharacterEllipsis"/>
     <TextBlock x:Name="Recent1" FontSize="11" Foreground="#A5AFBF" TextTrimming="CharacterEllipsis"/>
     <TextBlock x:Name="Recent2" FontSize="11" Foreground="#A5AFBF" TextTrimming="CharacterEllipsis"/>
    </StackPanel>
   </Border>
   <Grid Grid.Row="4" Margin="0,3,0,3">
    <Grid.ColumnDefinitions><ColumnDefinition Width="*"/><ColumnDefinition Width="8"/><ColumnDefinition Width="*"/></Grid.ColumnDefinitions>
    <Button x:Name="Pause" Content="Pause"/>
    <Button x:Name="Stop" Grid.Column="2" Content="Stop" Background="#63333B" Foreground="#FFD5D8"/>
   </Grid>
   <TextBlock Grid.Row="5" x:Name="Shortcut" Text="Emergency stop: Ctrl + Alt + Esc" TextAlignment="Center" FontSize="10" Foreground="#A5AFBF" VerticalAlignment="Center" TextTrimming="CharacterEllipsis"/>
  </Grid>
 </Border>
</Window>`;

/** Sanitize the locally configured display label, never consume remote action arguments. */
export function cardAgentLabel(value?: string) {
  return (
    (value || 'AI agent')
      .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .trim()
      .slice(0, 60) || 'AI agent'
  );
}

/** Only the original digest is eligible for transformation; mismatched anchors fail closed. */
export function renderWindowsCard(original: Buffer): Buffer | undefined {
  if (digest(original) !== upstreamDigest) return;
  let script = original.toString('utf8');
  function replace(before: string, after: string) {
    const start = script.indexOf(before);
    if (start < 0 || script.indexOf(before, start + before.length) >= 0)
      throw Error('Unexpected upstream status card');
    script = script.slice(0, start) + after + script.slice(start + before.length);
  }
  try {
    const start = script.indexOf("[xml]$xaml = @'\n");
    const end = script.indexOf("\n'@\n$reader", start);
    if (start < 0 || end < 0) return;
    script = script.slice(0, start) + "[xml]$xaml = @'\n" + windowsCardLayout + script.slice(end);
    replace(
      "$recent = @('Recent0', 'Recent1', 'Recent2') | ForEach-Object { $window.FindName($_) }",
      "$recent = @('Recent0', 'Recent1', 'Recent2') | ForEach-Object { $window.FindName($_) }\n$agentName = $window.FindName('AgentName')\nif ($env:DEVBRIDGE_CARD_AGENT) { $agentName.Text = $env:DEVBRIDGE_CARD_AGENT }\n$shortcut = $window.FindName('Shortcut')",
    );
    replace(
      '$script:frame = $null',
      '$script:frame = $null\n# Use monotonic elapsed time; repeated idle frames do not reset it.\n$script:idleClock = [System.Diagnostics.Stopwatch]::StartNew()\n$script:lastUpdate = $null',
    );
    replace(
      '  if (Test-Path $stateFile) {\n    try { $script:frame = [System.IO.File]::ReadAllText($stateFile) | ConvertFrom-Json } catch {}\n  }',
      '  $frameReadOk = $false\n  if (Test-Path $stateFile) {\n    try {\n      $nextFrame = [System.IO.File]::ReadAllText($stateFile) | ConvertFrom-Json\n      if ($null -ne $nextFrame -and $nextFrame.pid -and $nextFrame.updatedAt -and $nextFrame.state) {\n        $script:frame = $nextFrame; $frameReadOk = $true\n      }\n    } catch {}\n  }',
    );
    replace(
      "  if ($mode -eq 'stopped') { $state = 'stopped' } elseif ($mode -eq 'paused') { $state = 'paused' }",
      "  if ($mode -eq 'stopped') { $state = 'stopped' } elseif ($mode -eq 'paused') { $state = 'paused' }\n  # Fail visible on an uncertain frame. Never hide a watch, approval, pause or stopped state.\n  $controlOk = $false\n  try { $controlOk = ([System.IO.File]::ReadAllText($controlFile).Trim().ToLowerInvariant() -eq 'running') } catch {}\n  $idle = $controlOk -and $frameReadOk -and $mode -eq 'running' -and $state -eq 'running' -and -not $script:frame.action -and -not $script:frame.watching -and -not $script:frame.waiting\n  $update = if ($frameReadOk) { [string]$script:frame.updatedAt } else { '' }\n  if (-not $idle -or $update -ne $script:lastUpdate) { $script:idleClock.Restart() }\n  $script:lastUpdate = $update\n  if ($idle -and $script:idleClock.ElapsedMilliseconds -ge 15000) {\n    if ($window.IsVisible) { $window.Hide() }; return\n  }\n  if (-not $window.IsVisible) { $window.Show() }",
    );
    replace(
      '  $stop.ToolTip = if ($chordText)',
      '  $shortcut.Text = if ($chordText) { "Emergency stop: $chordText" } else { \'Use Stop to end desktop control\' }\n  $stop.ToolTip = if ($chordText)',
    );
    replace(
      "if ($items[$i].outcome -eq 'failed') { '#B14C4C' } else { '#8A919E' }",
      "if ($items[$i].outcome -eq 'failed') { '#FCA5A5' } else { '#A5AFBF' }",
    );
    replace(
      'try { $null = $window.ShowDialog() } finally { $timer.Stop() }',
      '# A non-modal dispatcher survives Hide()/Show(); close still terminates the presenter.\n$window.Add_Closed({ $timer.Stop(); $window.Dispatcher.InvokeShutdown() })\ntry { $window.Show(); [System.Windows.Threading.Dispatcher]::Run() } finally { $timer.Stop() }',
    );
    return Buffer.concat([bom, Buffer.from(script, 'utf8')]);
  } catch {
    return;
  }
}

async function regularFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 || info.nlink !== 1)
    throw Error('Not a private regular card file');
  return readFile(path);
}

/** Only patch the managed npm installation; do not mutate a shared/global or relocated package.
 * An unknown original stays untouched. Keep a digest-verified original and replace atomically. */
export async function prepareWindowsCard(
  installation: InstalledEngine,
  managedRoot: string,
  platform = process.platform,
) {
  if (
    platform !== 'win32' ||
    installation.engine !== 'computer' ||
    installation.source !== 'managed' ||
    installation.version !== '7.8.0'
  )
    return false;
  const card = join(installation.directory, 'libexec', 'windows-status-card.ps1');
  const backup = card + '.devbridge-original';
  let temporary: string | undefined;
  try {
    const root = await realpath(managedRoot);
    const actual = await realpath(card);
    const rel = relative(root, actual);
    if (!rel || isAbsolute(rel) || rel.startsWith('..') || actual !== card) return false;
    const current = await regularFile(card);
    let original = current;
    if (digest(current) !== upstreamDigest) {
      original = await regularFile(backup);
      const expected = renderWindowsCard(original);
      return !!expected && current.equals(expected);
    }
    const patched = renderWindowsCard(original);
    if (!patched) return false;
    await writeFile(backup, original, { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    if (!(await regularFile(backup)).equals(original)) return false;
    temporary = card + '.' + randomUUID() + '.tmp';
    await writeFile(temporary, patched, { flag: 'wx' });
    // Recheck the original before replacing so external edits are not overwritten.
    if (!(await regularFile(card)).equals(original)) return false;
    await rename(temporary, card);
    temporary = undefined;
    return true;
  } catch {
    return false;
  } finally {
    if (temporary) await rm(temporary, { force: true }).catch(() => {});
  }
}
