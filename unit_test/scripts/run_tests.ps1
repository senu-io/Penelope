param(
    [ValidateSet("backend", "frontend", "full")]
    [string]$Suite = "full",
    [ValidateSet("", "unit", "role_boundaries", "roles", "db", "concurrency", "idempotency", "mwa", "ledger", "append_only", "services", "audit", "bootstrap", "health", "auth", "sessions", "rbac", "api_keys", "admin", "security", "rate_limit", "catalog", "dashboard", "data_io", "seed", "http")]
    [string]$Target = "",
    [switch]$Private,
    [string]$RepoRootOverride = ""
)

$ErrorActionPreference = "Continue"

# reject invalid flag combinations before running any checks
if (-not [string]::IsNullOrWhiteSpace($Target)) {
    if ($Private) {
        [Console]::Error.WriteLine("Invalid arguments: -Target cannot be combined with -Private.")
        exit 1
    }
    if ($Suite -ne "backend") {
        [Console]::Error.WriteLine("Invalid arguments: backend -Target '$Target' requires -Suite backend (cannot be used with -Suite $Suite).")
        exit 1
    }
}

# resolve [Penelope] repo root whether invoked from unit_test/scripts/ or .private_tests/scripts/
if (-not [string]::IsNullOrWhiteSpace($RepoRootOverride)) {
    $repoRoot = [System.IO.Path]::GetFullPath($RepoRootOverride)
} else {
    $scriptDir = $PSScriptRoot
    if ($scriptDir -match '[\\/]\.private_tests[\\/]scripts$') {
        $repoRoot = [System.IO.Path]::GetFullPath((Join-Path $scriptDir "..\..\.."))
    } else {
        $repoRoot = [System.IO.Path]::GetFullPath((Join-Path $scriptDir "..\.."))
    }
}

$baseUtDir = Join-Path $repoRoot "unit_test"
$targetUtDir = if ($Private) { Join-Path $baseUtDir ".private_tests" } else { $baseUtDir }
$reportsDir = Join-Path $targetUtDir "reports"
[System.IO.Directory]::CreateDirectory($reportsDir) | Out-Null
$timestamp = Get-Date -Format "yyyyMMdd_HHmmss"

$results = @()
$overallPass = $true
$testRunnerSteps = 0
$totalTestsRun = 0

function Add-StepResult {
    param(
        [string]$Name,
        [string]$Status,
        [int]$ExitCode,
        [long]$DurationMs,
        [int]$TestsExecuted,
        [string]$Output
    )
    if ($Status -ne "PASS") { $script:overallPass = $false }
    $script:results += [PSCustomObject]@{
        Step          = $Name
        Status        = $Status
        ExitCode      = $ExitCode
        DurationMs    = $DurationMs
        TestsExecuted = $TestsExecuted
        Output        = $Output.Trim()
    }
}

function Format-CommandOutput {
    param([object[]]$RawStream)
    $lines = foreach ($item in $RawStream) {
        if ($item -is [System.Management.Automation.ErrorRecord]) {
            $item.Exception.Message
        } else {
            "$item"
        }
    }
    $joined = ($lines -join [Environment]::NewLine)
    [regex]::Replace($joined, '\x1B\[[0-9;]*[a-zA-Z]', '').Trim()
}

function Invoke-QualityStep {
    param([string]$Name, [scriptblock]$Action)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $raw = & $Action 2>&1
    $exitCode = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 1 }
    $sw.Stop()
    $output = Format-CommandOutput $raw
    $status = if ($exitCode -eq 0) { "PASS" } else { "FAIL" }
    Add-StepResult -Name $Name -Status $status -ExitCode $exitCode -DurationMs $sw.ElapsedMilliseconds -TestsExecuted 0 -Output $output
}

function Invoke-TestRunnerStep {
    param([string]$Name, [scriptblock]$Action, [string]$CountPattern)
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $raw = & $Action 2>&1
    $exitCode = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 1 }
    $sw.Stop()

    # strip ansi escape codes before counting passed tests; fail if 0 tests ran
    $cleanOutput = Format-CommandOutput $raw
    $totalExecuted = 0
    $regexMatches = [regex]::Matches($cleanOutput, $CountPattern)
    foreach ($m in $regexMatches) {
        $totalExecuted += [int]$m.Groups[1].Value
    }

    $script:testRunnerSteps += 1
    $script:totalTestsRun += $totalExecuted

    $status = if ($exitCode -eq 0 -and $totalExecuted -gt 0) { "PASS" } else { "FAIL" }
    if ($exitCode -eq 0 -and $totalExecuted -eq 0) {
        $cleanOutput = $cleanOutput + "`r`n[ERROR] Command exited 0 but executed 0 tests. Vacuous PASS is forbidden."
        $exitCode = 1
    }
    Add-StepResult -Name $Name -Status $status -ExitCode $exitCode -DurationMs $sw.ElapsedMilliseconds -TestsExecuted $totalExecuted -Output $cleanOutput
}

if ($Suite -in @("backend", "full")) {
    $cargoToml = Join-Path $repoRoot "backend\Cargo.toml"
    if (Test-Path -LiteralPath $cargoToml) {
        Invoke-QualityStep "Rust Format Check (cargo fmt --check)" {
            Push-Location -LiteralPath (Join-Path $repoRoot "backend")
            cargo fmt --all -- --check
            Pop-Location
        }
        Invoke-QualityStep "Rust Lint Check (cargo clippy -- -D warnings)" {
            Push-Location -LiteralPath (Join-Path $repoRoot "backend")
            cargo clippy --all-targets -- -D warnings
            Pop-Location
        }
        if ($Private) {
            $privateTargetFile = Join-Path $repoRoot "backend\tests\private_suite.rs"
            $privateVaultFile = Join-Path $repoRoot "unit_test\.private_tests\backend\private_suite.rs"
            $copiedPrivateTarget = $false
            try {
                if ((-not (Test-Path -LiteralPath $privateTargetFile)) -and (Test-Path -LiteralPath $privateVaultFile)) {
                    [System.IO.Directory]::CreateDirectory((Split-Path -Parent $privateTargetFile)) | Out-Null
                    Copy-Item -LiteralPath $privateVaultFile -Destination $privateTargetFile
                    $copiedPrivateTarget = $true
                }
                if (Test-Path -LiteralPath $privateTargetFile) {
                    Invoke-TestRunnerStep -Name "Rust Isolated Private Integration Target (--test private_suite)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                        Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                        $env:PENELOPE_PRIVATE_TESTS = "1"
                        cargo test --test private_suite -- --nocapture
                        Pop-Location
                    }
                } else {
                    Add-StepResult -Name "Rust Isolated Private Integration Target (--test private_suite)" -Status "FAIL" -ExitCode 1 -DurationMs 0 -TestsExecuted 0 -Output "PRIVATE_TARGET_NOT_FOUND: Missing $privateTargetFile."
                }
            } finally {
                if ($copiedPrivateTarget -and (Test-Path -LiteralPath $privateTargetFile)) {
                    Remove-Item -LiteralPath $privateTargetFile -Force -ErrorAction SilentlyContinue
                }
            }

            # invoke local verification checks if present
            $privateChecksScript = Join-Path $repoRoot "unit_test\.private_tests\scripts\run_private_checks.ps1"
            if (Test-Path -LiteralPath $privateChecksScript) {
                Invoke-QualityStep "Local verification checks" {
                    powershell -ExecutionPolicy Bypass -File $privateChecksScript
                }
            }
        } else {
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -eq "unit") {
                Invoke-TestRunnerStep -Name "Rust Unit Tests (--lib)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --lib -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("role_boundaries", "roles", "db")) {
                Invoke-TestRunnerStep -Name "Rust Integration: Role & Boundary Isolation (--test db_role_boundaries)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --test db_role_boundaries -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("concurrency", "idempotency", "db")) {
                Invoke-TestRunnerStep -Name "Rust Integration: Concurrency & Idempotency (--test db_concurrency_and_idempotency)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --test db_concurrency_and_idempotency -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("mwa", "ledger", "append_only", "db")) {
                Invoke-TestRunnerStep -Name "Rust Integration: MWA Costing & Append-Only Triggers (--test db_mwa_and_append_only)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --test db_mwa_and_append_only -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("services", "audit", "bootstrap", "db")) {
                Invoke-TestRunnerStep -Name "Rust Integration: Audit Service & Admin Bootstrap (--test db_services_audit_and_bootstrap)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --features test-helpers --test db_services_audit_and_bootstrap -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("health", "http")) {
                Invoke-TestRunnerStep -Name "Rust Integration: HTTP Health Routes (--test http_health)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --test http_health -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("auth", "sessions", "http")) {
                Invoke-TestRunnerStep -Name "Rust Integration: HTTP Auth & Sessions (--test http_auth_and_sessions)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --test http_auth_and_sessions -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("rbac", "api_keys", "http")) {
                Invoke-TestRunnerStep -Name "Rust Integration: HTTP RBAC & API Keys (--test http_rbac_and_api_keys)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --test http_rbac_and_api_keys -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("admin", "audit", "http")) {
                Invoke-TestRunnerStep -Name "Rust Integration: HTTP Admin & Audit Logs (--test http_admin_and_audit)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --test http_admin_and_audit -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("security", "rate_limit", "http")) {
                Invoke-TestRunnerStep -Name "Rust Integration: HTTP Security & Rate Limiting (--test http_security_and_rate_limit)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --test http_security_and_rate_limit -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("catalog", "http")) {
                Invoke-TestRunnerStep -Name "Rust Integration: HTTP Catalog & Encrypted Notes (--test http_catalog_and_notes)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --test http_catalog_and_notes -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("ledger", "dashboard", "http")) {
                Invoke-TestRunnerStep -Name "Rust Integration: HTTP Stock Ledger & Dashboard (--test http_ledger_and_dashboard)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --test http_ledger_and_dashboard -- --nocapture
                    Pop-Location
                }
            }
            if ([string]::IsNullOrWhiteSpace($Target) -or $Target -in @("data_io", "seed", "http")) {
                Invoke-TestRunnerStep -Name "Rust Integration: HTTP Data Exchange & Seed (--test http_data_io_and_seed)" -CountPattern 'test result: ok\.\s+(\d+)\s+passed' -Action {
                    Push-Location -LiteralPath (Join-Path $repoRoot "backend")
                    cargo test --features test-helpers --test http_data_io_and_seed -- --nocapture
                    Pop-Location
                }
            }
        }
    } else {
        Add-StepResult -Name "Rust Backend Suite" -Status "FAIL" -ExitCode 1 -DurationMs 0 -TestsExecuted 0 -Output "SUITE_NOT_FOUND: Missing $cargoToml."
    }
}

if ($Suite -in @("frontend", "full")) {
    $pkgJson = Join-Path $repoRoot "frontend\package.json"
    if (Test-Path -LiteralPath $pkgJson) {
        if ($Private) {
            Invoke-TestRunnerStep -Name "Frontend Isolated Private Tests (vitest private.config)" -CountPattern 'Tests\s+(\d+)\s+passed' -Action {
                Push-Location -LiteralPath (Join-Path $repoRoot "frontend")
                npm.cmd run test:private
                Pop-Location
            }
        } else {
            Invoke-TestRunnerStep -Name "Frontend Public Unit Tests (vitest public)" -CountPattern 'Tests\s+(\d+)\s+passed' -Action {
                Push-Location -LiteralPath (Join-Path $repoRoot "frontend")
                npm.cmd test
                Pop-Location
            }
        }
    } else {
        Add-StepResult -Name "Frontend Suite" -Status "FAIL" -ExitCode 1 -DurationMs 0 -TestsExecuted 0 -Output "SUITE_NOT_FOUND: Missing $pkgJson."
    }
}

if ($results.Count -eq 0 -or $testRunnerSteps -eq 0 -or $totalTestsRun -eq 0) {
    Add-StepResult -Name "Test Execution Gate" -Status "FAIL" -ExitCode 1 -DurationMs 0 -TestsExecuted 0 -Output "Zero tests were executed ($testRunnerSteps test steps, $totalTestsRun tests). Vacuous PASS is forbidden."
}

$finalStatus = if ($overallPass) { "PASS" } else { "FAIL" }
$modeTag = if ($Private) { "private_${Suite}" } else { $Suite }
$reportBase = "ut_report_${timestamp}_${modeTag}_${finalStatus}"
$mdPath = Join-Path $reportsDir "$reportBase.md"
$jsonPath = Join-Path $reportsDir "$reportBase.json"

$reportObj = @{
    timestamp = (Get-Date -Format "o")
    repo_root = $repoRoot
    suite     = $Suite
    private   = [bool]$Private
    status    = $finalStatus
    steps     = $results
}
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$jsonText = $reportObj | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($jsonPath, $jsonText, $utf8NoBom)

$md = @()
$md += "# Penelope Test Report ($reportBase)"
$md += ""
$md += "- Timestamp: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
$md += "- Suite: $Suite (Private: $([bool]$Private))"
$md += "- Status: $finalStatus"
$md += ""
$md += "| Step | Status | Exit Code | Tests Executed | Duration (ms) |"
$md += "| :--- | :--- | ---: | ---: | ---: |"
foreach ($r in $results) {
    $md += "| $($r.Step) | $($r.Status) | $($r.ExitCode) | $($r.TestsExecuted) | $($r.DurationMs) |"
}
$md += ""
$md += "## Detailed Output"
foreach ($r in $results) {
    $md += ""
    $md += "### $($r.Step) [$($r.Status)]"
    $md += '```text'
    $md += $r.Output
    $md += '```'
}

[System.IO.File]::WriteAllText($mdPath, ($md -join "`r`n"), $utf8NoBom)
Write-Output "Generated report: $mdPath"
if (-not $overallPass) { exit 1 }
