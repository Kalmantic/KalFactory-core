#include <errno.h>
#include <inttypes.h>
#include <limits.h>
#include <libproc.h>
#include <stdio.h>
#include <string.h>
#include <sys/proc_info.h>
#include <unistd.h>

static int canonical_pid(const char *text, pid_t *result) {
  unsigned long value = 0;
  if (*text < '1' || *text > '9') return 0;
  for (const char *cursor = text; *cursor; cursor++) {
    if (*cursor < '0' || *cursor > '9') return 0;
    unsigned digit = (unsigned)(*cursor - '0');
    if (value > ((unsigned long)INT_MAX - digit) / 10) return 0;
    value = value * 10 + digit;
  }
  if (value <= 1) return 0;
  *result = (pid_t)value;
  return 1;
}
static const char *failed(int error, int later) {
  if (error == ESRCH && later) return "changed";
  if (error == EPERM || error == EACCES) return "denied";
  return "other";
}
static const char *bsd(pid_t pid, struct proc_bsdinfo *info, int initial, int *absent) {
  memset(info, 0, sizeof(*info));
  errno = 0;
  int count = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, info, (int)sizeof(*info));
  int error = errno;
  if (count <= 0 && initial && error == ESRCH) { *absent = 1; return NULL; }
  if (count != (int)sizeof(*info)) {
    if (count > 0 || error == 0) return "incomplete";
    return failed(error, !initial);
  }
  if (info->pbi_pid != (uint32_t)pid || info->pbi_ppid > INT_MAX ||
      info->pbi_pgid == 0 || info->pbi_pgid > INT_MAX || info->pbi_start_tvusec >= 1000000)
    return "incomplete";
  return NULL;
}
static const char *path_for(pid_t pid, char *path, size_t *length) {
  memset(path, 0, PROC_PIDPATHINFO_MAXSIZE);
  errno = 0;
  int count = proc_pidpath(pid, path, PROC_PIDPATHINFO_MAXSIZE);
  int error = errno;
  if (count <= 0) return error == 0 ? "incomplete" : failed(error, 1);
  if (count >= PROC_PIDPATHINFO_MAXSIZE) return "incomplete";
  const char *end = memchr(path, '\0', (size_t)count + 1);
  if (!end || path[0] != '/' || end == path) return "incomplete";
  *length = (size_t)(end - path);
  return NULL;
}
static void error_row(pid_t pid, const char *error) {
  printf("{\"pid\":%d,\"state\":\"error\",\"error\":\"%s\"}", (int)pid, error);
}
static void observe(pid_t pid) {
  struct proc_bsdinfo before, after;
  char path_a[PROC_PIDPATHINFO_MAXSIZE], path_b[PROC_PIDPATHINFO_MAXSIZE];
  size_t length_a = 0, length_b = 0;
  int absent = 0;
  const char *error = bsd(pid, &before, 1, &absent);
  if (absent) { printf("{\"pid\":%d,\"state\":\"absent\"}", (int)pid); return; }
  if (error) { error_row(pid, error); return; }
  error = path_for(pid, path_a, &length_a);
  if (error) { error_row(pid, error); return; }
  errno = 0;
  pid_t sid_a = getsid(pid);
  int error_a = errno;
  if (sid_a <= 0) { error_row(pid, error_a == 0 ? "incomplete" : failed(error_a, 1)); return; }
  errno = 0;
  pid_t sid_b = getsid(pid);
  int error_b = errno;
  if (sid_b <= 0) { error_row(pid, error_b == 0 ? "incomplete" : failed(error_b, 1)); return; }
  error = path_for(pid, path_b, &length_b);
  if (error) { error_row(pid, error); return; }
  error = bsd(pid, &after, 0, &absent);
  if (error) { error_row(pid, error); return; }
  if (sid_a != sid_b || before.pbi_pid != after.pbi_pid || before.pbi_ppid != after.pbi_ppid ||
      before.pbi_pgid != after.pbi_pgid || before.pbi_start_tvsec != after.pbi_start_tvsec ||
      before.pbi_start_tvusec != after.pbi_start_tvusec || length_a != length_b ||
      memcmp(path_a, path_b, length_a) != 0) { error_row(pid, "changed"); return; }
  printf("{\"pid\":%d,\"state\":\"present\",\"ppid\":%u,\"pgid\":%u,\"sid\":%d,\"startSeconds\":\"%" PRIu64 "\",\"startMicroseconds\":\"%" PRIu64 "\",\"pathHex\":\"",
    (int)pid, before.pbi_ppid, before.pbi_pgid, (int)sid_a, before.pbi_start_tvsec, before.pbi_start_tvusec);
  for (size_t i = 0; i < length_a; i++) printf("%02x", (unsigned char)path_a[i]);
  fputs("\"}", stdout);
}
int rea_observe(int argc, char **argv) {
  pid_t pids[2];
  if (argc < 2 || argc > 3) { fputs("invalid-input\n", stderr); return 2; }
  for (int i = 1; i < argc; i++)
    if (!canonical_pid(argv[i], &pids[i-1])) { fputs("invalid-input\n", stderr); return 2; }
  if (argc == 3 && pids[0] == pids[1]) { fputs("invalid-input\n", stderr); return 2; }
  fputs("{\"schemaVersion\":2,\"results\":[", stdout);
  for (int i = 0; i < argc - 1; i++) { if (i) fputc(',', stdout); observe(pids[i]); }
  fputs("]}\n", stdout);
  if (fflush(stdout) != 0) return 3;
  return ferror(stdout) ? 3 : 0;
}
