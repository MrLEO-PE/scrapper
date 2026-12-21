# The desktop cat (Leo, 2026-12-21): every hour, asks the Gmail sender which schools answered "apply through our form",
# and while any of those forms is left to fill, a cat sits in the corner of the screen. Click it for the list.
# Holds no secret: SENDER_URL and SENDER_SECRET are read from the repo's .env at run time.
# A form leaves the list once its link is in %LOCALAPPDATA%\jobs-cat\done.txt ("Mark done", or Claude after submitting).
#   powershell -ExecutionPolicy Bypass -File tools\action-cat.ps1         show the cat when something is waiting
#   powershell -ExecutionPolicy Bypass -File tools\action-cat.ps1 -List   print what is waiting, no window
param([switch]$List)

$repo = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $env:LOCALAPPDATA 'jobs-cat'
New-Item -ItemType Directory -Force $dir | Out-Null
$doneFile = Join-Path $dir 'done.txt'
if (-not (Test-Path $doneFile)) { New-Item -ItemType File $doneFile | Out-Null }

# One cat at a time: the hourly run leaves when one is already on screen.
$mutex = New-Object System.Threading.Mutex($false, 'Local\JobsActionCat')
if (-not $List -and -not $mutex.WaitOne(0)) { exit }

$cfg = @{}
Get-Content (Join-Path $repo '.env') | ForEach-Object {
  if ($_ -match '^\s*([A-Z_]+)\s*=\s*"?([^"]*?)"?\s*$') { $cfg[$Matches[1]] = $Matches[2] }
}
$body = @{ secret = $cfg.SENDER_SECRET; action = 'outcomes' } | ConvertTo-Json -Compress
try {
  $res = Invoke-RestMethod -Uri $cfg.SENDER_URL -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 150
} catch {
  if ($List) { Write-Output "The sender did not answer: $($_.Exception.Message)" }
  exit
}
$all = if ($res.outcomes) { $res.outcomes } else { $res }
$done = @(Get-Content $doneFile | Where-Object { $_ })
$script:pending = New-Object System.Collections.ArrayList
foreach ($o in $all) {
  if ($o.kind -eq 'portal' -and $o.link -and $done -notcontains $o.link) { [void]$script:pending.Add($o) }
}

if ($List) {
  Write-Output "$($script:pending.Count) form(s) to fill"
  $script:pending | ForEach-Object { Write-Output "$($_.date)  $($_.email)  $($_.link)" }
  exit
}
if (-not $script:pending.Count) { exit }

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

function Close-Cat { $script:cat.Close() }

function Show-List {
  $f = New-Object System.Windows.Forms.Form
  $f.Text = 'Application forms to fill'
  $f.Size = New-Object System.Drawing.Size(860, 420)
  $f.StartPosition = 'CenterScreen'
  $f.TopMost = $true
  $lv = New-Object System.Windows.Forms.ListView
  $lv.View = 'Details'; $lv.FullRowSelect = $true; $lv.MultiSelect = $false
  $lv.Dock = 'Fill'
  [void]$lv.Columns.Add('Answered', 90); [void]$lv.Columns.Add('School address', 260); [void]$lv.Columns.Add('Form', 480)
  foreach ($o in $script:pending) {
    $it = New-Object System.Windows.Forms.ListViewItem($o.date)
    [void]$it.SubItems.Add($o.email); [void]$it.SubItems.Add($o.link); $it.Tag = $o
    [void]$lv.Items.Add($it)
  }
  if ($lv.Items.Count) { $lv.Items[0].Selected = $true }
  $bar = New-Object System.Windows.Forms.FlowLayoutPanel
  $bar.Dock = 'Bottom'; $bar.Height = 44
  $sel = { if ($lv.SelectedItems.Count) { $lv.SelectedItems[0].Tag } }
  $b1 = New-Object System.Windows.Forms.Button; $b1.Text = 'Open form'; $b1.Width = 120
  $b1.Add_Click({ $o = & $sel; if ($o) { Start-Process $o.link } })
  $b2 = New-Object System.Windows.Forms.Button; $b2.Text = 'Ask Claude to fill'; $b2.Width = 150
  $b2.Add_Click({
    $o = & $sel; if (-not $o) { return }
    $prompt = "Use the fill-application-form skill on this form: $($o.link) . The school answered from $($o.email) on $($o.date). Stop before Submit and show me every answer."
    Set-Clipboard -Value $prompt
    Start-Process powershell -WorkingDirectory $repo -ArgumentList '-NoExit', '-Command', "claude `"$prompt`""
  })
  $b3 = New-Object System.Windows.Forms.Button; $b3.Text = 'Mark done'; $b3.Width = 120
  $b3.Add_Click({
    if (-not $lv.SelectedItems.Count) { return }
    $it = $lv.SelectedItems[0]
    Add-Content -Path $doneFile -Value $it.Tag.link
    $script:pending.Remove($it.Tag)
    $lv.Items.Remove($it)
    $script:badge.Text = [string]$script:pending.Count
    if (-not $script:pending.Count) { $f.Close(); Close-Cat }
  })
  $b4 = New-Object System.Windows.Forms.Button; $b4.Text = 'Close'; $b4.Width = 100
  $b4.Add_Click({ $f.Close() })
  $bar.Controls.AddRange(@($b1, $b2, $b3, $b4))
  $f.Controls.Add($lv); $f.Controls.Add($bar)
  [void]$f.ShowDialog()
}

$script:cat = New-Object System.Windows.Forms.Form
$cat.FormBorderStyle = 'None'; $cat.TopMost = $true; $cat.ShowInTaskbar = $false
$cat.StartPosition = 'Manual'; $cat.Size = New-Object System.Drawing.Size(140, 140)
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$cat.Location = New-Object System.Drawing.Point(($wa.Right - 160), ($wa.Bottom - 160))
$cat.BackColor = [System.Drawing.Color]::Magenta; $cat.TransparencyKey = [System.Drawing.Color]::Magenta

$face = New-Object System.Windows.Forms.Label
$face.Text = [char]::ConvertFromUtf32(0x1F431)
$face.Font = New-Object System.Drawing.Font('Segoe UI Emoji', 60)
$face.ForeColor = [System.Drawing.Color]::DarkOrange
$face.Dock = 'Fill'; $face.TextAlign = 'MiddleCenter'; $face.Cursor = 'Hand'
$script:badge = New-Object System.Windows.Forms.Label
$badge.Text = [string]$script:pending.Count
$badge.Font = New-Object System.Drawing.Font('Segoe UI', 12, [System.Drawing.FontStyle]::Bold)
$badge.ForeColor = 'White'; $badge.BackColor = 'Crimson'; $badge.TextAlign = 'MiddleCenter'
$badge.Size = New-Object System.Drawing.Size(30, 30); $badge.Location = New-Object System.Drawing.Point(104, 6)
$tip = New-Object System.Windows.Forms.ToolTip
$tip.SetToolTip($face, "$($script:pending.Count) application form(s) to fill. Click me. Right-click: hide until next hour.")
$face.Add_MouseUp({ param($s, $e) if ($e.Button -eq 'Right') { Close-Cat } else { Show-List } })
$cat.Controls.Add($badge); $cat.Controls.Add($face)
[System.Windows.Forms.Application]::Run($cat)
