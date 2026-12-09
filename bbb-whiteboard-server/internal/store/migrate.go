package store

import (
	"context"
	"fmt"
	"slices"
)

// Migrate is migrate.ts plus the refusal: EnsureTable; an applied version not in migrations is
// ErrUnknownSchemaVersion (wrapped with the version) before anything is applied; then every
// migration not applied, in version order, each with Apply; the first error stops it.
func Migrate(ctx context.Context, db MigrationDB, migrations []Migration) error {
	if err := db.EnsureTable(ctx); err != nil {
		return fmt.Errorf("store: schema_migrations: %w", err)
	}
	applied, err := db.Applied(ctx)
	if err != nil {
		return fmt.Errorf("store: schema_migrations: %w", err)
	}
	known := make(map[int]bool, len(migrations))
	for _, m := range migrations {
		known[m.Version] = true
	}
	done := make(map[int]bool, len(applied))
	for _, v := range applied {
		if !known[v] {
			return fmt.Errorf("%w: version %d", ErrUnknownSchemaVersion, v)
		}
		done[v] = true
	}
	ordered := slices.Clone(migrations)
	slices.SortStableFunc(ordered, func(a, b Migration) int { return a.Version - b.Version })
	highest := 0
	for _, v := range applied {
		highest = max(highest, v)
	}
	for _, m := range ordered {
		if done[m.Version] {
			continue
		}
		if err := db.Apply(ctx, m); err != nil {
			schemaVersion.Store(int64(highest))
			return fmt.Errorf("store: migration %d: %w", m.Version, err)
		}
		highest = max(highest, m.Version)
	}
	// wb_schema_version.
	schemaVersion.Store(int64(highest))
	return nil
}
