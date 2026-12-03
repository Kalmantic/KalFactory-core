#ifndef OPENFACTORY_REA_GROUP_POLICY_H
#define OPENFACTORY_REA_GROUP_POLICY_H
#include <sys/types.h>
enum rea_group_mode { REA_GROUP_EXACT = 1, REA_GROUP_EMPTY = 2 };
enum rea_group_state { REA_GROUP_ERROR = 0, REA_GROUP_MATCH = 1, REA_GROUP_OBSERVED_EMPTY = 2 };
struct rea_group_result { enum rea_group_state state; const char *error; };
struct rea_group_result rea_classify_group(enum rea_group_mode mode, const pid_t *expected, int expected_count, int bytes, int observed_errno, const pid_t members[3]);
#endif
