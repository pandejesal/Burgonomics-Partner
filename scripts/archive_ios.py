"""Archive locally on macOS; export only, never upload or deploy."""
import base64
import os
import pathlib
import plistlib
import re
import secrets
import shlex
import subprocess
import sys
import tempfile

SIGNING_KEYS = ('ASC_API_KEY_BASE64', 'ASC_KEY_ID', 'ASC_ISSUER_ID', 'APPLE_TEAM_ID',
                'IOS_CERTIFICATE_BASE64', 'IOS_CERTIFICATE_PASSWORD', 'IOS_PROFILE_BASE64')
# Step-scoped secrets present on the archive step that native build tools
# (xcodebuild, security) never need; strip them from every child environment so
# build phases, Swift plugins or wrapper scripts cannot read them.
STEP_SCOPED_SECRETS = ('MOBILE_PRODUCTION_ENV', 'GOOGLE_SERVICE_INFO_PLIST_BASE64')
CHILD_ENV_STRIPPED = SIGNING_KEYS + STEP_SCOPED_SECRETS
SECURITY_INPUT_MAX_BYTES = 4095
BUNDLE_ID = 'com.burgonomics.partner'
KEYCHAIN_FILENAME = 'signing.keychain-db'

OPT_IN_ENV = 'IOS_DISTRIBUTION_OPT_IN'
SIMULATOR_ONLY_ENV = 'CI_SIMULATOR_ONLY'

# Apple identifier shapes. These values are path-derived: the key id and team id
# are concatenated into filenames and build settings, and the profile UUID
# becomes a filename inside the user's Provisioning Profiles directory.
API_KEY_ID_RE = re.compile(r'^[A-Z0-9]{10}$')
TEAM_ID_RE = re.compile(r'^[A-Z0-9]{10}$')
UUID_RE = re.compile(r'^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$')
BUILD_NUMBER_RE = re.compile(r'^[0-9]+$')
MARKETING_VERSION_RE = re.compile(r'^[0-9]+\.[0-9]+\.[0-9]+$')


def version_overrides(env):
    """Validated CURRENT_PROJECT_VERSION / MARKETING_VERSION xcodebuild settings.

    Set by the release lane (scripts/bump-release-version.mjs output) so the
    archived build number is the bumped, strictly-increased one. Absent env
    means no override (committed settings apply); malformed fails first.
    """
    overrides = []
    build = env.get('CURRENT_PROJECT_VERSION') or ''
    if build:
        if not BUILD_NUMBER_RE.fullmatch(build) or int(build) < 1:
            raise ValueError('CURRENT_PROJECT_VERSION override must be a positive integer; refusing to archive')
        overrides.append('CURRENT_PROJECT_VERSION=' + build)
    marketing = env.get('MARKETING_VERSION') or ''
    if marketing:
        if not MARKETING_VERSION_RE.fullmatch(marketing):
            raise ValueError('MARKETING_VERSION override must be X.Y.Z; refusing to archive')
        overrides.append('MARKETING_VERSION=' + marketing)
    return overrides


def apply_version_cli_args(argv, env):
    """Translate --current-project-version/--marketing-version into env overrides."""
    env = dict(env)
    args = list(argv or [])
    index = 0
    while index < len(args):
        name, separator, value = args[index].partition('=')
        if name in ('--current-project-version', '--marketing-version'):
            if not separator:
                index += 1
                if index >= len(args):
                    raise ValueError(name + ' requires a value; refusing to archive')
                value = args[index]
            env['CURRENT_PROJECT_VERSION' if name == '--current-project-version' else 'MARKETING_VERSION'] = value
        index += 1
    return env


def signing_mode(env):
    """Decide unsigned vs signed. Distribution requires explicit consent.

    Signing material in the environment is NOT consent: secrets may be wired for
    future use, and that must never silently authorise a distributable build.
    Consent is the exact string 'true' in IOS_DISTRIBUTION_OPT_IN, which no CI
    default and no secret can supply.

    Ordering is load-bearing: consent is checked BEFORE completeness so material
    without consent fails closed, and every rejection happens before any
    temporary directory, subprocess, profile or keychain work.
    """
    present = [key for key in SIGNING_KEYS if env.get(key)]
    opted_in = env.get(OPT_IN_ENV) == 'true'
    simulator_only = env.get(SIMULATOR_ONLY_ENV) == 'true'

    if simulator_only and (opted_in or present):
        raise ValueError(
            'CI_SIMULATOR_ONLY=true forbids iOS distribution signing; unset '
            + SIMULATOR_ONLY_ENV + ' or ' + OPT_IN_ENV)

    if not present and not opted_in:
        return 'unsigned'

    if not opted_in:
        raise ValueError(
            'iOS signing material present without ' + OPT_IN_ENV + "='true'; "
            'refusing to sign or to fall back to an unsigned archive')

    missing = [key for key in SIGNING_KEYS if not env.get(key)]
    if missing:
        raise ValueError('Incomplete iOS signing secrets: ' + ', '.join(missing))
    return 'signed'


def require_identifier(env, name, pattern):
    """Validate a path-derived identifier before any native work.

    ``fullmatch`` is required: ``re.match`` with a trailing ``$`` accepts one
    trailing newline, so an otherwise-valid value plus '\\n' would pass.
    """
    value = env.get(name) or ''
    if not pattern.fullmatch(value):
        raise ValueError(name + ' is not a well-formed Apple identifier; refusing to sign')
    return value


def validate_signing_identifiers(env):
    """Validate every path-derived signing identifier (signed mode only)."""
    return {
        'key_id': require_identifier(env, 'ASC_KEY_ID', API_KEY_ID_RE),
        'team_id': require_identifier(env, 'APPLE_TEAM_ID', TEAM_ID_RE),
        'issuer_id': require_identifier(env, 'ASC_ISSUER_ID', UUID_RE),
    }


def decode_base64_secret(name, env=None):
    """Decode a base64 signing secret, tolerating the line wrapping a shell emits.

    R4-F19: the previous call passed the raw environment value straight to
    ``base64.b64decode(..., validate=True)``. A secret produced by ``base64``
    (which wraps at 76 columns by default) or by an editor that hard-wraps a
    long value therefore failed validation with "Excess data after padding" --
    a correct credential rejected for its newlines. Whitespace is not data in
    base64, so it is stripped BEFORE validation; every non-whitespace character
    still has to be in the alphabet, so a genuinely corrupt secret still fails.
    """
    environment = os.environ if env is None else env
    raw = environment.get(name) or ''
    compact = ''.join(raw.split())
    if not compact:
        raise ValueError(name + ' is empty; refusing to sign')
    return base64.b64decode(compact, validate=True)


def require_profile_uuid(profile):
    """Validate the UUID decoded from the CMS payload.

    The UUID cannot be validated earlier: it only exists after the decode
    command needed to read it. This runs immediately after that decode, before
    any path is derived from it and before any keychain state is touched.
    """
    value = profile.get('UUID')
    if not isinstance(value, str) or not UUID_RE.fullmatch(value):
        raise ValueError('provisioning profile UUID is not a well-formed UUID; refusing to install a derived path')
    return value


def child_env(parent=None):
    """Copy the parent environment minus signing/step-scoped secrets."""
    env = dict(os.environ if parent is None else parent)
    for key in CHILD_ENV_STRIPPED:
        env.pop(key, None)
    return env


def _security_arg(value):
    """Quote one argument for ``security -i`` and refuse control characters.

    Apple's SecurityTool split_line accepts backslash escapes and single/double
    quotes, and its interactive reader has a 4096-byte line buffer. Refuse
    anything that could split the line or overflow the buffer so a secret can
    never be truncated into a different command.
    """
    if not isinstance(value, str) or value == '':
        raise ValueError('security interactive input refuses empty or non-string arguments')
    if any(ord(ch) < 0x20 or ord(ch) == 0x7f for ch in value):
        raise ValueError('security interactive input refuses control characters')
    return '"' + value.replace('\\', '\\\\').replace('"', '\\"') + '"'


def security_interactive_line(args):
    """One command line for ``security -q -i`` with no secret in argv."""
    line = ' '.join(_security_arg(arg) for arg in args) + '\n'
    if len(line.encode('utf-8')) > SECURITY_INPUT_MAX_BYTES:
        raise ValueError('security interactive command exceeds input limit; refusing to sign')
    return line


def run_security_stdin(command, *args, **kwargs):
    """Run a SecurityTool command through stdin so secrets never enter argv."""
    line = security_interactive_line((command,) + args)
    return run('security', '-q', '-i', input=line, text=True, **kwargs)


def run(*args, **kwargs):
    # Always pass a copy without step-scoped secrets so native build phases never
    # inherit credentials; callers may not override this with a raw environment.
    if 'env' in kwargs:
        kwargs['env'] = child_env(kwargs['env'])
    else:
        kwargs['env'] = child_env()
    return subprocess.run(args, check=True, **kwargs)


class CleanupError(RuntimeError):
    """Fail closed: an owned cleanup step failed and no primary error existed."""

    def __init__(self, failures):
        self.failures = tuple(failures)
        super().__init__('iOS signing cleanup failed: ' + ', '.join(self.failures))


def _report_cleanup_failure(label, error):
    """Best-effort diagnostics: never argv, paths, secrets or exception text.

    A diagnostic sink can itself fail (closed pipe, unreadable stderr). That must
    never interrupt the remaining cleanup steps or replace the primary error, so
    the write is guarded and its own failure is discarded.
    """
    try:
        print('warning: signed archive cleanup step failed: ' + label
              + ' (' + type(error).__name__ + ')', file=sys.stderr, flush=True)
    except Exception:
        # Only ordinary sink failures are swallowed; genuine cancellation is not.
        pass


def _write_owned_file(path, data, register_owner):
    """Create `path` exclusively, then write it. `register_owner` runs at creation.

    O_EXCL decides ownership atomically, so a preexisting or concurrently
    installed file is never adopted. Registering before the first write means a
    partially written file is still ours to remove, while a failed exclusive
    creation leaves foreign files untouched.
    """
    try:
        descriptor = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        raise ValueError('Refusing to overwrite existing provisioning profile') from None
    primary = None
    try:
        register_owner()
        remaining = memoryview(data)
        while remaining:
            written = os.write(descriptor, remaining)
            if written <= 0:
                raise OSError('short write while installing owned file')
            remaining = remaining[written:]
    except BaseException as error:
        primary = error
        raise
    finally:
        try:
            os.close(descriptor)
        except OSError:
            # A close failure must not replace the write failure that caused it.
            if primary is None:
                raise


def _delete_keychain(keychain):
    result = subprocess.run(['security', 'delete-keychain', keychain], check=False,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            env=child_env())
    # Keychain creation is owned from before the command runs, so any nonzero
    # status is a cleanup failure; the next step still clears any left-over file.
    if result.returncode != 0:
        raise OSError('cleanup command exited with status ' + str(result.returncode))


def _cleanup(directory, keychain, previous, installed, profile_owned, keychain_attempted,
             search_list_attempted):
    """Attempt every owned cleanup step; return (failed_labels, cancellation).

    Labels are fixed strings so diagnostics never contain argv, secrets or
    exception text. The restore argv is the exact pre-run list as parsed,
    including entries containing spaces and the empty list; what `security` does
    with an empty list is not asserted here because it is macOS-only.

    Each step is isolated, so one failure (command, OS or diagnostic) cannot stop
    the rest. A BaseException that is not an ordinary Exception (cancellation) is
    remembered and re-raised only when no primary error already exists.
    """
    steps = []
    if search_list_attempted:
        steps.append(('restore-keychain-search-list',
                      lambda: run('security', 'list-keychains', '-d', 'user', '-s', *previous)))
    if keychain_attempted:
        steps.append(('delete-keychain', lambda: _delete_keychain(keychain)))
        steps.append(('remove-keychain-file',
                      lambda: pathlib.Path(keychain).unlink(missing_ok=True)))
    if profile_owned:
        steps.append(('remove-installed-profile',
                      lambda: installed.unlink(missing_ok=True)))
    # Owned temporary-directory teardown runs last and unconditionally, so a
    # failed native step cannot strand the run's secrets on disk. It is never
    # configured to ignore errors: a teardown failure is a cleanup failure.
    steps.append(('remove-signing-tempdir', directory.cleanup))
    failures = []
    cancellation = None
    for label, action in steps:
        try:
            action()
        except BaseException as error:
            failures.append(label)
            if not isinstance(error, Exception) and cancellation is None:
                cancellation = error
            try:
                _report_cleanup_failure(label, error)
            except BaseException as report_error:
                # Diagnostics are best effort: a broken sink must neither stop
                # the remaining steps nor replace the error being reported.
                if not isinstance(report_error, Exception) and cancellation is None:
                    cancellation = report_error
    return tuple(failures), cancellation


def _signed_archive(archive):
    # Identifiers are validated before the temporary directory exists, so a
    # hostile value can never reach a filename, keychain path or argv.
    identifiers = validate_signing_identifiers(os.environ)
    # Validate the certificate password before any native work or tempdir; a
    # control byte or oversized value must fail before security runs.
    _security_arg(os.environ.get('IOS_CERTIFICATE_PASSWORD') or '')
    # The temporary directory is created first and torn down inside the same
    # protected region as every other owned resource: on Python the context
    # manager's __exit__ would otherwise run after our finally and could replace
    # a primary build error with a teardown OSError.
    directory = tempfile.TemporaryDirectory(prefix='ios-signing-', dir=os.environ.get('RUNNER_TEMP'))
    root = pathlib.Path(directory.name)
    keychain = str(root / KEYCHAIN_FILENAME)
    installed = None
    installed_owned = False
    keychain_attempted = False
    search_list_attempted = False
    previous = []
    primary = None

    def register_owner():
        nonlocal installed_owned
        installed_owned = True

    try:
        key = root / ('AuthKey_' + identifiers['key_id'] + '.p8')
        cert = root / 'distribution.p12'
        profile = root / 'profile.mobileprovision'
        for path, name in [(key, 'ASC_API_KEY_BASE64'), (cert, 'IOS_CERTIFICATE_BASE64'), (profile, 'IOS_PROFILE_BASE64')]:
            path.write_bytes(decode_base64_secret(name)); path.chmod(0o600)
        data = plistlib.loads(subprocess.check_output(['security', 'cms', '-D', '-i', str(profile)],
                                                      env=child_env()))
        team = identifiers['team_id']
        entitlements = data.get('Entitlements') or {}
        # The UUID only exists after the decode above: validate it before any
        # path is derived from it and before any keychain state is created.
        profile_uuid = require_profile_uuid(data)
        if entitlements.get('application-identifier') != team + '.' + BUNDLE_ID or entitlements.get('aps-environment') != 'production':
            raise ValueError('Distribution profile bundle/team or production push entitlement mismatch')
        installed = pathlib.Path.home() / 'Library/MobileDevice/Provisioning Profiles' / ('review-' + profile_uuid + '.mobileprovision')
        installed.parent.mkdir(parents=True, exist_ok=True)
        password = secrets.token_urlsafe(32)
        previous = shlex.split(subprocess.check_output(['security', 'list-keychains', '-d', 'user'],
                                                       text=True, env=child_env()))
        _write_owned_file(installed, profile.read_bytes(), register_owner)
        keychain_attempted = True
        run_security_stdin('create-keychain', '-p', password, keychain)
        run('security', 'set-keychain-settings', '-lut', '21600', keychain)
        run_security_stdin('unlock-keychain', '-p', password, keychain)
        run_security_stdin('import', str(cert), '-P', os.environ['IOS_CERTIFICATE_PASSWORD'], '-A', '-t', 'cert', '-f', 'pkcs12', '-k', keychain, stdout=subprocess.DEVNULL)
        run_security_stdin('set-key-partition-list', '-S', 'apple-tool:,apple:,codesign:', '-k', password, keychain, stdout=subprocess.DEVNULL)
        search_list_attempted = True
        run('security', 'list-keychains', '-d', 'user', '-s', keychain, *previous)
        auth = ['-allowProvisioningUpdates', '-authenticationKeyPath', str(key), '-authenticationKeyID', identifiers['key_id'], '-authenticationKeyIssuerID', identifiers['issuer_id']]
        run(*archive, *auth, 'DEVELOPMENT_TEAM=' + team, 'CODE_SIGN_STYLE=Manual', 'CODE_SIGN_IDENTITY=Apple Distribution', 'PROVISIONING_PROFILE_SPECIFIER=' + profile_uuid, 'archive')
        export = root / 'ExportOptions.plist'
        export.write_bytes(plistlib.dumps({'method': 'app-store-connect', 'destination': 'export', 'teamID': team, 'signingStyle': 'manual', 'signingCertificate': 'Apple Distribution', 'provisioningProfiles': {BUNDLE_ID: profile_uuid}}))
        run('xcodebuild', '-exportArchive', '-archivePath', 'build/App.xcarchive', '-exportPath', 'build/ipa', '-exportOptionsPlist', str(export), *auth)
    except BaseException as error:
        primary = error
        raise
    finally:
        failures, cancellation = _cleanup(directory, keychain, previous, installed,
                                          installed_owned, keychain_attempted,
                                          search_list_attempted)
        if primary is not None:
            if failures:
                try:
                    primary.cleanup_failures = failures
                except Exception:
                    pass
            raise
        if cancellation is not None:
            raise cancellation
        if failures:
            raise CleanupError(failures)


STAGE_LABELS = {
    'consent': 'ios-signing-consent',
    'signing': 'ios-signing',
    'archive': 'ios-archive',
    'cleanup': 'ios-signing-cleanup',
}

def failure_label(error):
    """Fixed (stage, type) label for an error. Never the message or argv."""
    name = type(error).__name__
    if isinstance(error, CleanupError):
        return STAGE_LABELS['cleanup'], name
    if isinstance(error, ValueError):
        text = str(error)
        if OPT_IN_ENV in text or 'Incomplete iOS signing secrets' in text:
            return STAGE_LABELS['consent'], name
        return STAGE_LABELS['signing'], name
    if isinstance(error, subprocess.CalledProcessError):
        cmd = getattr(error, 'cmd', None)
        executable = ''
        if isinstance(cmd, (list, tuple)) and cmd:
            executable = str(cmd[0])
        elif isinstance(cmd, str):
            parts = cmd.split()
            executable = parts[0] if parts else ''
        if os.path.basename(executable) == 'xcodebuild':
            return STAGE_LABELS['archive'], name
        return STAGE_LABELS['signing'], name
    return STAGE_LABELS['archive'], name


def report_cli_failure(stage, name, error):
    """Emit fixed labels only; never interpolate argv, paths or messages."""
    try:
        print('::error::iOS archive failed at ' + stage + ' (' + name + ')', file=sys.stderr, flush=True)
    except Exception:
        pass


def archive_with_cli_guard():
    """Run the archive, translating failures into a label-only report.

    Catches every ordinary Exception: CalledProcessError, TimeoutExpired or an
    unexpected RuntimeError can all carry argv or text containing the keychain
    and certificate passwords, so none may be printed. BaseException is
    deliberately NOT caught — cancellation and keyboard interrupt propagate.

    ``main()`` is unchanged and still raises the original object, so in-process
    callers and tests keep full diagnostics and cleanup labels.
    """
    try:
        main()
    except Exception as error:  # noqa: BLE001 - boundary: sanitize, never inspect
        stage, name = failure_label(error)
        report_cli_failure(stage, name, error)
        return 1
    return 0


def cli():
    """Process entry point: exit code only, never a traceback with argv."""
    try:
        os.environ.update(apply_version_cli_args(sys.argv[1:], os.environ))
    except ValueError:
        report_cli_failure(STAGE_LABELS['signing'], 'ValueError', None)
        return 1
    return archive_with_cli_guard()


def main():
    mode = signing_mode(os.environ)
    archive = ['xcodebuild', '-project', 'ios/App/App.xcodeproj', '-scheme', 'App',
               '-configuration', 'Release', '-destination', 'generic/platform=iOS',
               '-archivePath', 'build/App.xcarchive']
    # Validated before signing work: malformed overrides never reach xcodebuild.
    archive = archive + version_overrides(os.environ)
    if mode == 'unsigned':
        print('Signing secrets absent: creating unsigned archive, not an IPA.', flush=True)
        run(*archive, 'CODE_SIGNING_ALLOWED=NO', 'archive')
    else:
        _signed_archive(archive)
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as output:
            output.write('signed=' + str(mode == 'signed').lower() + '\n')


if __name__ == '__main__':
    sys.exit(cli())
