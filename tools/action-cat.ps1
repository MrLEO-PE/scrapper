# The desktop cat (Leo, 2026-12-21): every hour, asks the Gmail sender which schools answered "apply through our form",
# and while any of those forms is left to fill, a cat sits in the corner of the screen. Click it for the list.
# Holds no secret: SENDER_URL and SENDER_SECRET are read from the repo's .env at run time.
# A form leaves the list once its link is in %LOCALAPPDATA%\jobs-cat\done.txt ("Mark done", or Claude after submitting).
#   powershell -ExecutionPolicy Bypass -File tools\action-cat.ps1         show the cat when something is waiting
#   powershell -ExecutionPolicy Bypass -File tools\action-cat.ps1 -List   print what is waiting, no window
#   ... -Preview cat.png   draw the cat into a picture and stop (to check its look)
param([switch]$List, [string]$Preview)

$repo = Split-Path -Parent $PSScriptRoot
$dir = Join-Path $env:LOCALAPPDATA 'jobs-cat'
New-Item -ItemType Directory -Force $dir | Out-Null
$doneFile = Join-Path $dir 'done.txt'
if (-not (Test-Path $doneFile)) { New-Item -ItemType File $doneFile | Out-Null }

# One cat at a time: the hourly run leaves when one is already on screen.
$mutex = New-Object System.Threading.Mutex($false, 'Local\JobsActionCat')
if (-not $List -and -not $Preview -and -not $mutex.WaitOne(0)) { exit }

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
if (-not $script:pending.Count -and -not $Preview) { exit }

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
    $script:cat.Invalidate()
    if (-not $script:pending.Count) { $f.Close(); Close-Cat }
  })
  $b4 = New-Object System.Windows.Forms.Button; $b4.Text = 'Close'; $b4.Width = 100
  $b4.Add_Click({ $f.Close() })
  $bar.Controls.AddRange(@($b1, $b2, $b3, $b4))
  $f.Controls.Add($lv); $f.Controls.Add($bar)
  [void]$f.ShowDialog()
}

# The cat is drawn, not an emoji (Windows Forms cannot draw colour emoji), and the window is cut to its shape.
# Drawn on a 150 x 150 grid, then scaled down to $size pixels.
$size = 88
$k = $size / 150
function New-Pt($x, $y) { New-Object System.Drawing.Point($x, $y) }

$script:cat = New-Object System.Windows.Forms.Form
$cat.FormBorderStyle = 'None'; $cat.TopMost = $true; $cat.ShowInTaskbar = $false
$cat.StartPosition = 'Manual'; $cat.Size = New-Object System.Drawing.Size($size, $size)
$cat.BackColor = [System.Drawing.Color]::FromArgb(255, 176, 92); $cat.Cursor = 'Hand'
# Right side of the screen, a little above the taskbar.
$wa = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$cat.Location = New-Object System.Drawing.Point(($wa.Right - $size - 16), ($wa.Bottom - $size - 60))

$shape = New-Object System.Drawing.Drawing2D.GraphicsPath
$shape.AddEllipse(14, 44, 122, 100)
$shape.AddPolygon([System.Drawing.Point[]]@((New-Pt 22 76), (New-Pt 32 16), (New-Pt 66 50)))
$shape.AddPolygon([System.Drawing.Point[]]@((New-Pt 84 50), (New-Pt 118 16), (New-Pt 128 76)))
$shape.AddEllipse(108, 0, 42, 42)
$m = New-Object System.Drawing.Drawing2D.Matrix; $m.Scale($k, $k); $shape.Transform($m)
$cat.Region = New-Object System.Drawing.Region($shape)

$cat.Add_Paint({
  param($s, $e)
  $g = $e.Graphics; $g.SmoothingMode = 'AntiAlias'; $g.ScaleTransform($k, $k)
  $pink = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 150, 170))
  $g.FillPolygon($pink, [System.Drawing.Point[]]@((New-Pt 34 64), (New-Pt 38 32), (New-Pt 56 52)))
  $g.FillPolygon($pink, [System.Drawing.Point[]]@((New-Pt 94 52), (New-Pt 112 32), (New-Pt 116 64)))
  $black = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(45, 30, 25))
  $g.FillEllipse($black, 40, 76, 22, 26); $g.FillEllipse($black, 88, 76, 22, 26)
  $white = [System.Drawing.Brushes]::White
  $g.FillEllipse($white, 46, 80, 8, 9); $g.FillEllipse($white, 94, 80, 8, 9)
  $g.FillEllipse($white, 55, 93, 3, 3); $g.FillEllipse($white, 103, 93, 3, 3)
  $blush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(140, 255, 110, 130))
  $g.FillEllipse($blush, 24, 104, 20, 11); $g.FillEllipse($blush, 106, 104, 20, 11)
  $g.FillEllipse($pink, 70, 102, 10, 7)
  $pen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(90, 50, 30), 2.5)
  $g.DrawArc($pen, 64, 103, 11, 10, 0, 180); $g.DrawArc($pen, 75, 103, 11, 10, 0, 180)
  $thin = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(150, 90, 50, 30), 1.5)
  $g.DrawLine($thin, 50, 108, 22, 104); $g.DrawLine($thin, 100, 108, 128, 104)
  $g.FillEllipse([System.Drawing.Brushes]::Crimson, 108, 0, 42, 42)
  $f = New-Object System.Drawing.Font('Segoe UI', 17, [System.Drawing.FontStyle]::Bold)
  $sf = New-Object System.Drawing.StringFormat; $sf.Alignment = 'Center'; $sf.LineAlignment = 'Center'
  $g.DrawString([string]$script:pending.Count, $f, $white, (New-Object System.Drawing.RectangleF(108, 1, 42, 42)), $sf)
})
$tip = New-Object System.Windows.Forms.ToolTip
$tip.SetToolTip($cat, "$($script:pending.Count) application form(s) to fill. Click me. Right-click: hide until next hour.")
$cat.Add_MouseUp({ param($s, $e) if ($e.Button -eq 'Right') { Close-Cat } else { Show-List } })
if ($Preview) { $bmp = New-Object System.Drawing.Bitmap($size, $size); $cat.DrawToBitmap($bmp, $cat.ClientRectangle); (New-Object System.Drawing.Bitmap($bmp, ($size * 4), ($size * 4))).Save($Preview); exit }
[System.Windows.Forms.Application]::Run($cat)
