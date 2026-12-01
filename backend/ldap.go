package main

import (
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/go-ldap/ldap/v3"
)

// identityPrefix is added to every LDAP user and group before it reaches
// Kubernetes, so a directory entry can never become system:masters or any
// other built-in identity.
const identityPrefix = "ldap:"

// LDAPConfig is edited in the web UI and stored in the data directory.
type LDAPConfig struct {
	Enabled            bool   `json:"enabled"`
	Label              string `json:"label"`
	URL                string `json:"url"`
	StartTLS           bool   `json:"startTLS"`
	InsecureSkipVerify bool   `json:"insecureSkipVerify"`
	CACert             string `json:"caCert"`
	BindDN             string `json:"bindDN"`
	BindPassword       string `json:"bindPassword,omitempty"`
	UserBaseDN         string `json:"userBaseDN"`
	UsernameAttribute  string `json:"usernameAttribute"`
	UserFilter         string `json:"userFilter"`
	GroupBaseDN        string `json:"groupBaseDN"`
	GroupFilter        string `json:"groupFilter"`
	GroupNameAttribute string `json:"groupNameAttribute"`
	RequiredGroup      string `json:"requiredGroup"`
}

const defaultGroupFilter = "(|(member={dn})(uniqueMember={dn})(memberUid={username}))"

func (c LDAPConfig) withDefaults() LDAPConfig {
	def := func(v *string, d string) {
		*v = strings.TrimSpace(*v)
		if *v == "" {
			*v = d
		}
	}
	def(&c.Label, "LDAP")
	def(&c.URL, "")
	def(&c.BindDN, "")
	def(&c.UserBaseDN, "")
	def(&c.UsernameAttribute, "uid")
	def(&c.UserFilter, "")
	def(&c.GroupBaseDN, "")
	def(&c.GroupFilter, defaultGroupFilter)
	def(&c.GroupNameAttribute, "cn")
	def(&c.RequiredGroup, "")
	return c
}

var attributeName = regexp.MustCompile(`^[a-zA-Z][a-zA-Z0-9-]*$`)

func (c LDAPConfig) validate() error {
	u, err := url.Parse(c.URL)
	if err != nil || u.Hostname() == "" || (u.Scheme != "ldap" && u.Scheme != "ldaps") {
		return errors.New("server URL must look like ldap://host:389 or ldaps://host:636")
	}
	if c.StartTLS && u.Scheme == "ldaps" {
		return errors.New("StartTLS cannot be combined with ldaps://")
	}
	if c.UserBaseDN == "" {
		return errors.New("user base DN is required")
	}
	if c.BindDN != "" && c.BindPassword == "" {
		return errors.New("bind password is required when a bind DN is set")
	}
	if !attributeName.MatchString(c.UsernameAttribute) || !attributeName.MatchString(c.GroupNameAttribute) {
		return errors.New("attribute names may contain only letters, digits and hyphens")
	}
	if c.UserFilter != "" {
		if _, err := ldap.CompileFilter(c.UserFilter); err != nil {
			return errors.New("user filter is not a valid LDAP filter")
		}
	}
	if _, err := ldap.CompileFilter(groupFilter(c.GroupFilter, "cn=x", "x")); err != nil {
		return errors.New("group filter is not a valid LDAP filter")
	}
	if c.CACert != "" && !x509.NewCertPool().AppendCertsFromPEM([]byte(c.CACert)) {
		return errors.New("CA certificate is not valid PEM")
	}
	return nil
}

func groupFilter(template, dn, username string) string {
	return strings.NewReplacer("{dn}", ldap.EscapeFilter(dn), "{username}", ldap.EscapeFilter(username)).Replace(template)
}

// ldapStore persists the configuration. The file holds the bind password, so
// it is readable by the console user only.
type ldapStore struct {
	mu   sync.RWMutex
	path string
	cfg  LDAPConfig
}

func openLDAPStore(dir string) (*ldapStore, error) {
	s := &ldapStore{path: filepath.Join(dir, "ldap.json"), cfg: LDAPConfig{}.withDefaults()}
	data, err := os.ReadFile(s.path)
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, &s.cfg); err != nil {
		return nil, fmt.Errorf("%s: %w", s.path, err)
	}
	s.cfg = s.cfg.withDefaults()
	return s, nil
}

func (s *ldapStore) get() LDAPConfig {
	s.mu.RLock()
	defer s.mu.RUnlock()
	return s.cfg
}

func (s *ldapStore) set(c LDAPConfig) error {
	data, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(s.path), "ldap-*.tmp") // created with mode 0600
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(data)
	if err = errors.Join(err, tmp.Sync(), tmp.Close()); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), s.path); err != nil {
		return err
	}
	s.cfg = c
	return nil
}

var errLDAPCredentials = errors.New("invalid username or password")

func ldapConnect(c LDAPConfig) (*ldap.Conn, error) {
	u, err := url.Parse(c.URL)
	if err != nil {
		return nil, err
	}
	tlsCfg := &tls.Config{MinVersion: tls.VersionTLS12, ServerName: u.Hostname(), InsecureSkipVerify: c.InsecureSkipVerify}
	if c.CACert != "" {
		pool := x509.NewCertPool()
		pool.AppendCertsFromPEM([]byte(c.CACert))
		tlsCfg.RootCAs = pool
	}
	conn, err := ldap.DialURL(c.URL, ldap.DialWithTLSDialer(tlsCfg, &net.Dialer{Timeout: 10 * time.Second}))
	if err != nil {
		return nil, fmt.Errorf("cannot connect to the LDAP server: %w", err)
	}
	conn.SetTimeout(15 * time.Second)
	if c.StartTLS {
		if err := conn.StartTLS(tlsCfg); err != nil {
			conn.Close()
			return nil, fmt.Errorf("StartTLS failed: %w", err)
		}
	}
	return conn, nil
}

func serviceBind(conn *ldap.Conn, c LDAPConfig) error {
	var err error
	if c.BindDN == "" {
		err = conn.UnauthenticatedBind("")
	} else {
		err = conn.Bind(c.BindDN, c.BindPassword)
	}
	if err != nil {
		return fmt.Errorf("bind with the service account failed: %w", err)
	}
	return nil
}

// ldapLookup finds one user and their groups. With checkPassword it also
// verifies the password by binding as that user.
func ldapLookup(c LDAPConfig, username, password string, checkPassword bool) (UserInfo, error) {
	// An empty password would be an "unauthenticated bind", which many
	// servers accept: it must never count as a successful login.
	if username == "" || (checkPassword && password == "") {
		return UserInfo{}, errLDAPCredentials
	}
	conn, err := ldapConnect(c)
	if err != nil {
		return UserInfo{}, err
	}
	defer conn.Close()
	if err := serviceBind(conn, c); err != nil {
		return UserInfo{}, err
	}

	filter := fmt.Sprintf("(&(%s=%s)%s)", c.UsernameAttribute, ldap.EscapeFilter(username), c.UserFilter)
	res, err := conn.Search(ldap.NewSearchRequest(c.UserBaseDN, ldap.ScopeWholeSubtree, ldap.NeverDerefAliases,
		2, 10, false, filter, []string{c.UsernameAttribute}, nil))
	if ldap.IsErrorWithCode(err, ldap.LDAPResultSizeLimitExceeded) {
		return UserInfo{}, errLDAPCredentials
	}
	if err != nil {
		return UserInfo{}, fmt.Errorf("user search failed: %w", err)
	}
	if len(res.Entries) != 1 {
		return UserInfo{}, errLDAPCredentials
	}
	entry := res.Entries[0]
	name := entry.GetEqualFoldAttributeValue(c.UsernameAttribute)
	if !printable(name) {
		return UserInfo{}, errLDAPCredentials
	}

	if checkPassword {
		if err := conn.Bind(entry.DN, password); err != nil {
			if ldap.IsErrorWithCode(err, ldap.LDAPResultInvalidCredentials) {
				return UserInfo{}, errLDAPCredentials
			}
			return UserInfo{}, fmt.Errorf("user bind failed: %w", err)
		}
		if err := serviceBind(conn, c); err != nil {
			return UserInfo{}, err
		}
	}

	var groups []string
	if c.GroupBaseDN != "" {
		res, err := conn.SearchWithPaging(ldap.NewSearchRequest(c.GroupBaseDN, ldap.ScopeWholeSubtree, ldap.NeverDerefAliases,
			0, 15, false, groupFilter(c.GroupFilter, entry.DN, name), []string{c.GroupNameAttribute}, nil), 500)
		if err != nil {
			return UserInfo{}, fmt.Errorf("group search failed: %w", err)
		}
		for _, g := range res.Entries {
			if v := g.GetEqualFoldAttributeValue(c.GroupNameAttribute); printable(v) {
				groups = append(groups, v)
			}
		}
	}
	if c.RequiredGroup != "" && !slices.ContainsFunc(groups, func(g string) bool { return strings.EqualFold(g, c.RequiredGroup) }) {
		return UserInfo{}, errLDAPCredentials
	}

	user := UserInfo{Username: identityPrefix + name}
	for _, g := range groups {
		user.Groups = append(user.Groups, identityPrefix+g)
	}
	slices.Sort(user.Groups)
	return user, nil
}

func printable(s string) bool {
	return s != "" && !strings.ContainsFunc(s, unicode.IsControl)
}
