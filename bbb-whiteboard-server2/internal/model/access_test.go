// Symbols of internal/model these tests rely on: Access (NewAccess, UserIDs, EnsureUser, SetPresenter,
// Update, IsModerator, CanWrite, CanEdit, HidesOthersFor, IsVisibleTo, PermissionsFor), UserAccess,
// UserAccessChange, Permissions, Stored (see golden_test.go for the signatures).
package model_test

import (
	"sort"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/model"
)

func sortedIDs(access *model.Access) string {
	ids := append([]string(nil), access.UserIDs()...)
	sort.Strings(ids)
	return strings.Join(ids, ",")
}

// TestAccessUsers: how users enter the access (src/model/access.ts ensureUser, setPresenter, update).
func TestAccessUsers(t *testing.T) {
	access := model.NewAccess()
	if got := sortedIDs(access); got != "" {
		t.Fatalf("a new access knows %q, want nobody", got)
	}
	if access.CanWrite("nobody") || access.IsModerator("nobody") || access.HidesOthersFor("nobody") {
		t.Errorf("an unknown user can write, moderate or hides others")
	}
	if p := access.PermissionsFor("nobody"); p != (model.Permissions{}) {
		t.Errorf("permissions of an unknown user %+v, want all false", p)
	}

	access.EnsureUser("u1", true, false)
	access.EnsureUser("u1", false, true) // already known: not changed
	if !access.IsModerator("u1") || access.CanWrite("u1") {
		t.Errorf("ensureUser twice: moderator %v canWrite %v, want true false (the first call wins)", access.IsModerator("u1"), access.CanWrite("u1"))
	}
	access.EnsureUser("u2", false, true)
	if !access.CanWrite("u2") || access.IsModerator("u2") {
		t.Errorf("ensureUser presenter: canWrite %v moderator %v, want true false", access.CanWrite("u2"), access.IsModerator("u2"))
	}

	// setPresenter moves the flag to one user; an unknown one is added as a viewer presenter.
	access.SetPresenter("u3")
	if access.CanWrite("u2") || !access.CanWrite("u3") || access.IsModerator("u3") {
		t.Errorf("setPresenter(u3): u2 canWrite %v, u3 canWrite %v moderator %v; want false true false", access.CanWrite("u2"), access.CanWrite("u3"), access.IsModerator("u3"))
	}
	if got := sortedIDs(access); got != "u1,u2,u3" {
		t.Errorf("known users %s, want u1,u2,u3", got)
	}

	// update on an unknown user starts from the default viewer record.
	access.Update("u4", model.UserAccessChange{WriteAccess: ptr(true)})
	if !access.CanWrite("u4") || access.IsModerator("u4") || access.HidesOthersFor("u4") {
		t.Errorf("update(u4, writeAccess): canWrite %v moderator %v hides %v, want true false false", access.CanWrite("u4"), access.IsModerator("u4"), access.HidesOthersFor("u4"))
	}
	// update changes only the fields given.
	access.Update("u4", model.UserAccessChange{Role: ptr("MODERATOR")})
	if !access.CanWrite("u4") || !access.IsModerator("u4") {
		t.Errorf("update(u4, role): canWrite %v moderator %v, want true true", access.CanWrite("u4"), access.IsModerator("u4"))
	}
	access.Update("u4", model.UserAccessChange{WriteAccess: ptr(false)})
	if access.CanWrite("u4") || !access.IsModerator("u4") {
		t.Errorf("update(u4, no writeAccess): canWrite %v moderator %v, want false true", access.CanWrite("u4"), access.IsModerator("u4"))
	}
	// A presenter flag given by update is not exclusive (only setPresenter clears the others).
	access.Update("u1", model.UserAccessChange{Presenter: ptr(true)})
	if !access.CanWrite("u1") || !access.CanWrite("u3") {
		t.Errorf("update(u1, presenter): u1 canWrite %v u3 canWrite %v, want both true", access.CanWrite("u1"), access.CanWrite("u3"))
	}
	if got := sortedIDs(access); got != "u1,u2,u3,u4" {
		t.Errorf("known users %s, want u1,u2,u3,u4", got)
	}
}

// TestAccessRules: the access rules (DESIGN.md 6.5) on a few users; G-access holds the whole table.
func TestAccessRules(t *testing.T) {
	access := model.NewAccess()
	access.Update("presenter", fullUser(model.UserAccess{Role: "VIEWER", Presenter: true}))
	access.Update("writer", fullUser(model.UserAccess{Role: "VIEWER", WriteAccess: true}))
	access.Update("lockedWriter", fullUser(model.UserAccess{Role: "VIEWER", WriteAccess: true, Locked: true}))
	access.Update("viewer", fullUser(model.UserAccess{Role: "VIEWER", Locked: true}))
	access.Update("mod", fullUser(model.UserAccess{Role: "MODERATOR", WriteAccess: true}))
	access.Update("quietMod", fullUser(model.UserAccess{Role: "MODERATOR"}))

	t.Run("canWrite", func(t *testing.T) {
		for id, want := range map[string]bool{"presenter": true, "writer": true, "lockedWriter": true, "viewer": false, "mod": true, "quietMod": false, "ghost": false} {
			if got := access.CanWrite(id); got != want {
				t.Errorf("canWrite(%s) = %v, want %v", id, got, want)
			}
		}
	})

	t.Run("canEdit", func(t *testing.T) {
		cases := []struct {
			user, owner string
			want        bool
		}{
			{"writer", "writer", true},
			{"writer", "mod", false},
			{"presenter", "writer", true},
			{"presenter", "ghost", true},
			{"mod", "writer", true},
			{"quietMod", "quietMod", false}, // a moderator without write access edits nothing, not even own
			{"viewer", "viewer", false},
			{"ghost", "ghost", false},
			{"lockedWriter", "lockedWriter", true},
			{"lockedWriter", "writer", false},
		}
		for _, c := range cases {
			if got := access.CanEdit(c.user, storedBy(c.owner)); got != c.want {
				t.Errorf("canEdit(%s, by %s) = %v, want %v", c.user, c.owner, got, c.want)
			}
		}
	})

	t.Run("hidesOthersFor and isVisibleTo", func(t *testing.T) {
		for id := range map[string]bool{"presenter": true, "writer": true, "lockedWriter": true, "viewer": true, "mod": true, "quietMod": true} {
			if access.HidesOthersFor(id) {
				t.Errorf("hidesOthersFor(%s) without hideViewersAnnotation, want false", id)
			}
			if !access.IsVisibleTo("writer", id) {
				t.Errorf("isVisibleTo(writer, %s) without hideViewersAnnotation, want true", id)
			}
		}
		access.HideViewersAnnotation = true
		defer func() { access.HideViewersAnnotation = false }()
		for id, want := range map[string]bool{"presenter": false, "writer": false, "lockedWriter": true, "viewer": true, "mod": false, "quietMod": false, "ghost": false} {
			if got := access.HidesOthersFor(id); got != want {
				t.Errorf("hidesOthersFor(%s) = %v, want %v", id, got, want)
			}
		}
		cases := []struct {
			author, recipient string
			want              bool
		}{
			{"writer", "viewer", false},   // another viewer's element is hidden
			{"viewer", "viewer", true},    // own
			{"mod", "viewer", true},       // a moderator's
			{"quietMod", "viewer", true},  // a moderator's, write access or not
			{"presenter", "viewer", true}, // the presenter's
			{"ghost", "viewer", false},    // an unknown author's
			{"lockedWriter", "viewer", false},
			{"writer", "lockedWriter", false},
			{"writer", "writer", true}, // writer is not locked: sees everything
			{"viewer", "ghost", true},  // an unknown recipient hides nothing
		}
		for _, c := range cases {
			if got := access.IsVisibleTo(c.author, c.recipient); got != c.want {
				t.Errorf("isVisibleTo(%s, %s) = %v, want %v", c.author, c.recipient, got, c.want)
			}
		}
	})

	t.Run("permissionsFor", func(t *testing.T) {
		access.HideViewersAnnotation = true
		defer func() { access.HideViewersAnnotation = false }()
		want := map[string]model.Permissions{
			"presenter":    {CanWrite: true, CanEditOthers: true},
			"writer":       {CanWrite: true},
			"lockedWriter": {CanWrite: true, HideOthers: true},
			"viewer":       {HideOthers: true},
			"mod":          {CanWrite: true, CanEditOthers: true},
			"quietMod":     {},
			"ghost":        {},
		}
		for id, p := range want {
			if got := access.PermissionsFor(id); got != p {
				t.Errorf("permissionsFor(%s) = %+v, want %+v", id, got, p)
			}
		}
	})
}
