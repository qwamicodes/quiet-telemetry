# quiet · Gin · Layout, logger and constants

Follow the style rules and run order in `SKILL.md`. Tested on Gin 1.11–1.12 with Go 1.24–1.26.

## Step 1 — Map the codebase
Report each row with one real file path as evidence:

| | Finding | Evidence |
|---|---|---|
| Module path (`go.mod`) and Go version | | |
| Single service or several (`cmd/<name>/main.go` per binary) | | |
| Where shared packages live (`internal/…`, `pkg/…`) | | |
| Where config and env are read (`os.Getenv`, a config package, viper, envconfig) | | |
| Entry file where the router is built (`gin.New()` or `gin.Default()`) and middleware is `Use`d | | |
| Existing logger (`log`, `log/slog`, zerolog, zap, logrus) and access-log middleware (`gin.Logger()`) | | |
| Background jobs: queue, scheduler or cron (package, where workers run) | | |

Then propose one package for the logging code (for example `internal/qlog`) and the
files in it: constants, logger, request id, request event, and later fields, errors,
level and redact. Everything in this skill lives in that one package, so later phases
add files to it without new imports between them.
Where more than one path fits, give a numbered list and ask the user to select.

If the map found no background jobs, ask the user:
"Does this project run background jobs or scheduled tasks?"
- **No**: jobs are skipped in every later phase.
- **Not yet, but planned**: record it; the job event phase will offer options then.
- **Yes**: ask where they live, since the map missed them, and add them to the map.
Do not install anything for jobs in this phase.
Stop.

## Step 2 — Choose a logger
Ask the user to select one:

1. **log/slog** (standard library, Go 1.21+): no dependency; a `ReplaceAttr` function
   gives it quiet's keys.
2. **zerolog**: fast, writes JSON by default; set its timestamp and level field names.
3. **zap**: fast, structured; needs an encoder config for the same keys.

If the project already has a logger, list it as option 0 with what it would need to
match quiet's shape. Do not use access-log middleware (`gin.Logger()`) as the request
line: it writes its own text line per request, with the full URL.
Stop.

## Step 3 — Set up
In the agreed package, a constants file. Values that come from the environment are
read once at start:

```go
package qlog

import "os"

// Read once at start; set them in the deploy environment.
var (
	Service   = envOr("SERVICE_NAME", "<module or binary name>")
	Env       = envOr("APP_ENV", "development")
	Version   = os.Getenv("SERVICE_VERSION")
	CommitSHA = os.Getenv("COMMIT_SHA")
)

const (
	RequestIDHeader = "X-Request-Id"
	SlowMS          = 2000
	SampleRate      = 1.0
)

var RedactKeys = []string{"authorization", "cookie", "password", "token", "api_key", "secret"}

// envOr returns the variable's value, or fallback when it is unset or empty.
func envOr(name, fallback string) string {
	value := os.Getenv(name)
	if value == "" {
		return fallback
	}
	return value
}
```

If the codebase already reads config through one package, read these values through it
and keep only the names here.

The logger file, with log/slog:

```go
package qlog

import (
	"io"
	"log/slog"
	"os"
	"strings"
)

// Logger writes one JSON line per call, in quiet's shape, to stdout.
var Logger = newLogger(os.Stdout)

// newLogger writes quiet's shape to w; tests pass a buffer.
func newLogger(w io.Writer) *slog.Logger {
	return slog.New(slog.NewJSONHandler(w, &slog.HandlerOptions{
		Level:       slog.LevelInfo,
		ReplaceAttr: quietShape,
	})).With(deployFields()...)
}

// deployFields are on every line; version and commit are left out when unset.
func deployFields() []any {
	fields := []any{"service", Service, "env", Env}
	if Version != "" {
		fields = append(fields, "version", Version)
	}
	if CommitSHA != "" {
		fields = append(fields, "commit_sha", CommitSHA)
	}
	return fields
}

// quietShape renames slog's own keys to quiet's: a UTC "timestamp", a lowercase
// "level", and no "msg" (quiet names a line by its flow).
func quietShape(groups []string, attr slog.Attr) slog.Attr {
	if len(groups) > 0 {
		return attr
	}
	switch attr.Key {
	case slog.TimeKey:
		return slog.String("timestamp", attr.Value.Time().UTC().Format("2006-01-02T15:04:05.000Z"))
	case slog.LevelKey:
		return slog.String("level", strings.ToLower(attr.Value.String()))
	case slog.MessageKey:
		return slog.Attr{}
	}
	return attr
}
```

For another choice, match the same output: top-level fields, a `timestamp` key, a
lowercase `level` and no message key.

Run Gin in release mode outside development (`GIN_MODE=release`, or
`gin.SetMode(gin.ReleaseMode)`): in debug mode Gin prints its own `[GIN-debug]` lines.

Existing project: move logging magic values into the constants file and change only
the logger's setup. Leave existing log calls as they are.

## Step 4 — Record the layout
Create `docs/logging.md` with:
- **Layout**: the package and its files, the chosen logger, the constants file, and the
  jobs answer (the job system in use, "planned" or "none"). Later phases read this
  first.
- **Progress**: an empty list; the skill appends to it.

## Done when
`go vet ./...` passes, and the app prints one boot line at start
(`qlog.Logger.Info("", "flow", "boot")`):
`{"timestamp":"…","level":"info","service":"api","env":"development","version":"1.0.0","flow":"boot"}`
Stop. Show the diff and the boot line.
