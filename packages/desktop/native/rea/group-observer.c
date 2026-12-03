#include "group-policy.h"
#include <errno.h>
#include <limits.h>
#include <libproc.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/proc_info.h>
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
static int invalid(void) { fputs("invalid-input\n", stderr); return 2; }
int main(int argc, char **argv) {
  enum rea_group_mode mode;
  const char *mode_name;
  if (argc < 3 || argc > 4) return invalid();
  if (strcmp(argv[1], "exact") == 0) { mode = REA_GROUP_EXACT; mode_name = "exact"; }
  else if (strcmp(argv[1], "empty") == 0 && argc == 3) { mode = REA_GROUP_EMPTY; mode_name = "empty"; }
  else return invalid();
  pid_t expected[2];
  if (!canonical_pid(argv[2], &expected[0])) return invalid();
  int expected_count = mode == REA_GROUP_EXACT ? argc - 2 : 0;
  if (argc == 4 && (!canonical_pid(argv[3], &expected[1]) || expected[0] == expected[1])) return invalid();
  pid_t members[3] = {0, 0, 0};
  errno = 0;
  int bytes = proc_listpids(PROC_PGRP_ONLY, (uint32_t)expected[0], members, (int)sizeof(members));
  int observed_errno = errno;
  struct rea_group_result result = rea_classify_group(mode, expected, expected_count, bytes, observed_errno, members);
  printf("{\"schemaVersion\":2,\"mode\":\"%s\",\"groupPid\":%d,", mode_name, (int)expected[0]);
  if (result.state == REA_GROUP_ERROR) printf("\"state\":\"error\",\"error\":\"%s\"}\n", result.error);
  else if (result.state == REA_GROUP_OBSERVED_EMPTY) fputs("\"state\":\"empty\"}\n", stdout);
  else {
    pid_t first = expected[0];
    pid_t second = expected_count == 2 ? expected[1] : 0;
    if (expected_count == 2 && first > second) { first = expected[1]; second = expected[0]; }
    printf("\"state\":\"exact\",\"members\":[%d", (int)first);
    if (expected_count == 2) printf(",%d", (int)second);
    fputs("]}\n", stdout);
  }
  if (fflush(stdout) != 0) return 3;
  return ferror(stdout) ? 3 : 0;
}
