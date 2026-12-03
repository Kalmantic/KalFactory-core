#include "group-policy.h"
#include <errno.h>
#include <stddef.h>
static struct rea_group_result failure(const char *error) {
  return (struct rea_group_result){REA_GROUP_ERROR, error};
}
/* Pure policy: no syscall, process mutation or unknown member serialization. */
struct rea_group_result rea_classify_group(enum rea_group_mode mode, const pid_t *expected, int expected_count, int bytes, int observed_errno, const pid_t members[3]) {
  if (observed_errno != 0) return failure(observed_errno == EPERM || observed_errno == EACCES ? "denied" : "other");
  if (bytes < 0) return failure("incomplete");
  if (mode == REA_GROUP_EMPTY) {
    if (bytes == 0) return (struct rea_group_result){REA_GROUP_OBSERVED_EMPTY, NULL};
    return failure("unexpected_members");
  }
  if (mode != REA_GROUP_EXACT || expected == NULL || expected_count < 1 || expected_count > 2) return failure("incomplete");
  if (bytes == 0) return failure("incomplete");
  if (bytes >= 3 * (int)sizeof(pid_t)) return failure("capacity");
  if (bytes % (int)sizeof(pid_t) != 0) return failure("incomplete");
  int count = bytes / (int)sizeof(pid_t);
  if (count != expected_count) return failure("unexpected_members");
  for (int index = 0; index < count; index++) {
    if (members[index] <= 1) return failure("incomplete");
    if (index == 1 && members[0] == members[1]) return failure("incomplete");
    int found = 0;
    for (int other = 0; other < expected_count; other++) if (members[index] == expected[other]) found++;
    if (found != 1) return failure("unexpected_members");
  }
  return (struct rea_group_result){REA_GROUP_MATCH, NULL};
}
