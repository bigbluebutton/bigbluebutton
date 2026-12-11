# bbb-web coverage

The suite reached 42.9% of the methods in scope and 84.3% of their branches, and 86.5% of the lines in their packages (JaCoCo's count, generated code included).

- Methods not reached: 4 (triaged: 3; untriaged: 1)
- Methods ignored (generated, or not measured the same way twice): 1

| Package | Methods | Lines | Branches | Untriaged |
|---|---|---|---|---|
| `org.bigbluebutton.api` | 1/4 (25.0%) | 9/14 (64.3%) | 3/4 (75.0%) | 1 |
| `org.bigbluebutton.api2.domain` | 1/1 (100.0%) | 1/1 (100.0%) | 0/0 (n/a) | 0 |
| `org.bigbluebutton.web.controllers` | 1/2 (50.0%) | 80/89 (89.9%) | 40/47 (85.1%) | 0 |
| **Total** | 3/7 (42.9%) | 90/104 (86.5%) | 43/51 (84.3%) | 1 |

## The triage file doesn't fit the report

- methods[3] (org.bigbluebutton.api.Gone#log): no such method in scope in the report

## Reached in the baseline, not now

1 method(s); the allowance is 2.

- `org.bigbluebutton.api.MeetingService#endMeeting`

## Triage groups that claim no unreached method

- `org.bigbluebutton.api.* log`

---
org.bigbluebutton.api.MeetingService#log(Ljava/lang/String;I)V line 700
