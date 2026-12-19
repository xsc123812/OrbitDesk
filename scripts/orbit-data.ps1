# Only manage OrbitDesk's own data directory. Leave custom database locations alone.
$ErrorActionPreference = 'Stop'
$path = Join-Path (Split-Path -Parent $PSScriptRoot) 'data'
$dir = [System.IO.Directory]::CreateDirectory($path)
if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected data directory link.' }
$acl = Get-Acl -LiteralPath $path
$sid = [System.Security.Principal.SecurityIdentifier]
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
if ($acl.GetOwner($sid).Value -ne $user.Value) { throw 'Data directory belongs to another user.' }
$broad = @('S-1-1-0','S-1-5-11','S-1-5-32-545')
$rules = $acl.GetAccessRules($true, $true, $sid)
if ($rules | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -in $broad }) {
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in $rules) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -in $broad) {
            if (-not $rule.IsInherited) { $acl.RemoveAccessRuleSpecific($rule) }
        } elseif ($rule.IsInherited) {
            $acl.AddAccessRule($rule)
        }
    }
    $acl.AddAccessRule([System.Security.AccessControl.FileSystemAccessRule]::new(
        $user, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
    [System.IO.Directory]::SetAccessControl($path, $acl)
    $result = Get-Acl -LiteralPath $path
    if (-not $result.AreAccessRulesProtected) { throw "Data permissions unchanged." }
}
