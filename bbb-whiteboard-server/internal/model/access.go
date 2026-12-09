package model

// Moderator is the role of a moderator in the access records.
const Moderator = "MODERATOR"

// Viewer is the role every other user has.
const Viewer = "VIEWER"

// UserAccess is one user's access record (access.ts UserAccess).
type UserAccess struct {
	Role        string
	Presenter   bool
	WriteAccess bool
	Locked      bool
}

// UserAccessChange is Partial<UserAccess>: nil fields are left as they are.
type UserAccessChange struct {
	Role        *string
	Presenter   *bool
	WriteAccess *bool
	Locked      *bool
}

// Permissions is what a user is told of their own rights (access.ts Permissions).
type Permissions struct {
	CanWrite      bool `json:"canWrite"`
	CanEditOthers bool `json:"canEditOthers"`
	HideOthers    bool `json:"hideOthers"`
}

// Access is who may draw in one meeting, mirrored from akka-apps (access.ts MeetingAccess). The
// rules are akka's whiteboard access rules (DESIGN.md 6.5).
type Access struct {
	users map[string]*UserAccess

	HideViewersAnnotation      bool
	MultiUserWhiteboardEnabled bool
}

// NewAccess is an access that knows nobody.
func NewAccess() *Access {
	return &Access{users: map[string]*UserAccess{}}
}

// User is the user's record and whether the access knows the user.
func (a *Access) User(userID string) (UserAccess, bool) {
	u, ok := a.users[userID]
	if !ok {
		return UserAccess{}, false
	}
	return *u, true
}

// UserIDs lists the users the access knows, in no particular order.
func (a *Access) UserIDs() []string {
	ids := make([]string, 0, len(a.users))
	for id := range a.users {
		ids = append(ids, id)
	}
	return ids
}

// EnsureUser adds a user seen on a connection but not (yet) in the akka state, from the auth headers.
// A known user is left as it is.
func (a *Access) EnsureUser(userID string, isModerator, isPresenter bool) {
	if _, ok := a.users[userID]; ok {
		return
	}
	role := Viewer
	if isModerator {
		role = Moderator
	}
	a.users[userID] = &UserAccess{Role: role, Presenter: isPresenter}
}

// SetPresenter makes userID the only presenter; an unknown user is added as a viewer presenter.
func (a *Access) SetPresenter(userID string) {
	for id, u := range a.users {
		u.Presenter = id == userID
	}
	if _, ok := a.users[userID]; !ok {
		a.users[userID] = &UserAccess{Role: Viewer, Presenter: true}
	}
}

// Update changes the fields given; an unknown user starts from the default viewer record.
func (a *Access) Update(userID string, change UserAccessChange) {
	u := UserAccess{Role: Viewer}
	if old, ok := a.users[userID]; ok {
		u = *old
	}
	if change.Role != nil {
		u.Role = *change.Role
	}
	if change.Presenter != nil {
		u.Presenter = *change.Presenter
	}
	if change.WriteAccess != nil {
		u.WriteAccess = *change.WriteAccess
	}
	if change.Locked != nil {
		u.Locked = *change.Locked
	}
	a.users[userID] = &u
}

// IsModerator says whether the user is known with the moderator role.
func (a *Access) IsModerator(userID string) bool {
	u, ok := a.users[userID]
	return ok && u.Role == Moderator
}

// CanWrite: known, and presenter or with write access.
func (a *Access) CanWrite(userID string) bool {
	u, ok := a.users[userID]
	return ok && (u.Presenter || u.WriteAccess)
}

// CanEdit: CanWrite, and the element is the user's own or the user is presenter or moderator.
func (a *Access) CanEdit(userID string, stored *Stored) bool {
	u, ok := a.users[userID]
	if !ok || !(u.Presenter || u.WriteAccess) {
		return false
	}
	return stored.CreatedBy == userID || u.Presenter || u.Role == Moderator
}

// HidesOthersFor: a locked viewer under hideViewersAnnotation sees only moderators', the
// presenter's and own elements.
func (a *Access) HidesOthersFor(userID string) bool {
	u, ok := a.users[userID]
	if !ok || !a.HideViewersAnnotation {
		return false
	}
	return u.Role != Moderator && !u.Presenter && u.Locked
}

// IsVisibleTo says whether an element created by createdBy is sent to recipient.
func (a *Access) IsVisibleTo(createdBy, recipient string) bool {
	if !a.HidesOthersFor(recipient) {
		return true
	}
	if createdBy == recipient {
		return true
	}
	author, ok := a.users[createdBy]
	return ok && (author.Role == Moderator || author.Presenter)
}

// PermissionsFor is what the user is told of their rights.
func (a *Access) PermissionsFor(userID string) Permissions {
	u, ok := a.users[userID]
	return Permissions{
		CanWrite:      a.CanWrite(userID),
		CanEditOthers: ok && (u.Presenter || u.Role == Moderator) && a.CanWrite(userID),
		HideOthers:    a.HidesOthersFor(userID),
	}
}
