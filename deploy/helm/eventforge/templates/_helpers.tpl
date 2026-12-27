{{- define "eventforge.name" -}}eventforge{{- end -}}
{{- define "eventforge.fullname" -}}{{ .Release.Name }}-{{ include "eventforge.name" . }}{{- end -}}

{{/*
Refuses settings that the control plane Deployment would drop, override or hold in clear text.
*/}}
{{- define "eventforge.validateEnv" -}}
{{- $rendered := list "EVENTFORGE_RUNNER" "EVENTFORGE_RUNTIME_MODE" "EVENTFORGE_HOST" "EVENTFORGE_CODEX_WORKDIR" "EVENTFORGE_DEMO_MODE" "EVENTFORGE_ALLOWED_ORIGINS" -}}
{{- range $name, $unused := .Values.env -}}
{{- if not (has $name $rendered) -}}
{{- fail (printf "env.%s is not a value this chart renders: move it to extraEnv." $name) -}}
{{- end -}}
{{- end -}}
{{- $managed := concat $rendered (list "PORT" "DATABASE_URL" "OPENAI_API_KEY" "EVENTFORGE_ENCRYPTION_KEY" "GITHUB_WEBHOOK_SECRET" "GITHUB_APP_ID" "GITHUB_APP_PRIVATE_KEY" "LINEAR_WEBHOOK_SECRET" "LINEAR_CLIENT_ID" "LINEAR_CLIENT_SECRET" "SENTRY_WEBHOOK_SECRET" "SENTRY_AUTH_TOKEN") -}}
{{- $seen := list -}}
{{- range .Values.extraEnv -}}
{{- if not .name -}}
{{- fail "every extraEnv entry needs a name." -}}
{{- end -}}
{{- if has .name $managed -}}
{{- fail (printf "extraEnv %s is managed by the chart: set it through its own value." .name) -}}
{{- end -}}
{{- if has .name $seen -}}
{{- fail (printf "extraEnv %s is listed twice." .name) -}}
{{- end -}}
{{- $seen = append $seen .name -}}
{{- if regexMatch "SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE|CREDENTIAL|API_?KEY|_KEY$|DATABASE_URL" .name -}}
{{- $source := .valueFrom | default dict -}}
{{- if or (hasKey . "value") (not (hasKey $source "secretKeyRef")) -}}
{{- fail (printf "extraEnv %s holds a secret: use valueFrom.secretKeyRef." .name) -}}
{{- end -}}
{{- end -}}
{{- end -}}
{{- range .Values.extraEnvFrom -}}
{{- if not (or .secretRef .configMapRef) -}}
{{- fail "every extraEnvFrom entry needs a secretRef or a configMapRef." -}}
{{- end -}}
{{- end -}}
{{- end -}}
