// How each scanner is run: in a pinned container (default), or from PATH
// (SCAN_DOCKER=false, for machines without Docker).
//
// In containers the team's code is mounted read-only, the root filesystem is
// read-only, all capabilities are dropped, and gitleaks and licensee get no
// network. OSV-Scanner (vulnerability database) and Semgrep (rule registry)
// need the network.

export const IMAGES = {
  gitleaks: 'ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f',
  osv: 'ghcr.io/google/osv-scanner:v2.7.1@sha256:a70ffffc2bfd33482953e5d6b64c6fcdb30239717a07b0f0d3ab2859ce3e4cde',
  semgrep: 'semgrep/semgrep:1.187.0@sha256:0c8dfa7aa1ca8c50233ec9110e8cd88d139dedd603d56507493f74c6f4b3e062',
  licensee: 'judgekit-licensee:10.1.0', // built from audit/docker/licensee.Dockerfile
};

/**
 * Commands for the four scanners. `repo` and `out` are host paths; the
 * returned `prefix` is the repo path as the scanner sees it (for making
 * reported paths relative).
 */
export function scannerCommands({ repo, out, docker, semgrepConfig, uid, gid }) {
  const R = docker ? '/src' : repo;
  const O = docker ? '/out' : out;
  const specs = {
    gitleaks: { exe: 'gitleaks', image: IMAGES.gitleaks, network: false, timeout: 600_000,
      args: ['dir', R, '--report-format', 'json', '--report-path', `${O}/gitleaks.json`, '--redact', '--no-banner', '--exit-code', '0', '--log-level', 'error', '--max-target-megabytes', '5'] },
    osv: { exe: 'osv-scanner', entry: '/osv-scanner', image: IMAGES.osv, network: true, timeout: 600_000,
      args: ['scan', 'source', '--recursive', '--format', 'json', '--output', `${O}/osv.json`, '--no-call-analysis=all', R] },
    semgrep: { exe: 'semgrep', image: IMAGES.semgrep, network: true, timeout: 1_200_000,
      args: ['scan', '--config', semgrepConfig, '--metrics', 'off', '--json', '--output', `${O}/semgrep.json`, '--quiet', '--timeout', '30', '--max-target-bytes', '1000000', '--disable-version-check', R] },
    licensee: { exe: 'licensee', image: IMAGES.licensee, network: false, timeout: 120_000,
      args: ['detect', '--json', R] },
  };
  const cmds = {};
  for (const [name, s] of Object.entries(specs)) {
    cmds[name] = docker
      ? {
          cmd: 'docker',
          args: [
            'run', '--rm', '--read-only', '--tmpfs', '/tmp:rw,size=1g', '-e', 'HOME=/tmp', '-e', 'SEMGREP_SEND_METRICS=off',
            '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--memory', '4g', '--pids-limit', '1024',
            ...(s.network ? [] : ['--network', 'none']),
            ...(uid != null ? ['--user', `${uid}:${gid}`] : []),
            '-v', `${repo}:/src:ro`, '-v', `${out}:/out`,
            '--entrypoint', s.entry ?? s.exe, s.image, ...s.args,
          ],
          timeout: s.timeout,
        }
      : { cmd: s.exe, args: s.args, timeout: s.timeout };
  }
  return { cmds, prefix: R };
}
