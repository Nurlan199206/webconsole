IMAGE ?= webconsole:latest

.PHONY: build test e2e test-ldap docker run-backend run-frontend

build:            ## binary with embedded frontend (needs Go and Node)
	cd frontend && npm ci && npm run build
	cd backend && CGO_ENABLED=0 go build -tags timetzdata -trimpath -o ../bin/webconsole .

test:
	cd backend && go vet ./... && go test ./...
	cd frontend && npm test && npx tsc --noEmit

e2e:              ## E2E_URL=http://127.0.0.1:9000 E2E_TOKEN=<token> make e2e
	cd frontend && npm run e2e

docker:           ## build without local Go and Node
	docker build -t $(IMAGE) .

run-backend:      ## make run-backend API=https://host:6443 CA=ca.crt
	cd backend && go run . -api-server=$(API) $(if $(CA),-ca-file=$(abspath $(CA)))

test-ldap:        ## LDAP tests against a throwaway OpenLDAP container
	docker run -d --rm --name webconsole-test-ldap -p 127.0.0.1:1389:389 -e LDAP_DOMAIN=example.org -e LDAP_ADMIN_PASSWORD=admin osixia/openldap:1.5.0
	sleep 10
	docker exec -i webconsole-test-ldap ldapadd -x -H ldap://localhost -D cn=admin,dc=example,dc=org -w admin < deploy/ldap-test/users.ldif
	cd backend && LDAP_TEST_URL=ldap://127.0.0.1:1389 go test -count=1 -run RealDirectory -v ./...; s=$$?; docker stop webconsole-test-ldap; exit $$s

run-frontend:     ## dev server on :5173, /api is proxied to :9000
	cd frontend && npm run dev
