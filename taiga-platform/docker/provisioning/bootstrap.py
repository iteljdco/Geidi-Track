# =============================================================================
# Idempotent provisioning for a fresh Taiga instance (cloud lift).
# Run inside taiga-back via `manage.py shell` (the bootstrap.sh wrapper handles
# base64 exec + token capture). Re-running is safe: every step is get_or_create
# or a converging update.
#
# Covers the validated local setup: admin, eda-bot, application token, Intake
# project (scrum template → standard roles/priorities/severities), the Intake
# issue statuses, the three EDA provenance custom attributes, the least-privilege
# EDA Integration role + bot enrolment, and D-7 hardening.
#
# Config via env (all optional except ADMIN_PASSWORD when creating a new admin):
#   ADMIN_USERNAME(admin) ADMIN_EMAIL ADMIN_PASSWORD
#   EDA_BOT_USERNAME(eda-bot) EDA_BOT_EMAIL EDA_BOT_PASSWORD
#   PROJECT_NAME(Intake) PROJECT_SLUG(intake) APP_NAME(eda-bot-app) APP_NEXT_URL
#
# The ONLY secret printed is a single marker line the wrapper captures:
#   __BOOTSTRAP_SECRET__ EDA_BOT_APP_TOKEN=<token>
# Everything else is non-secret and prefixed "BOOTSTRAP:".
# =============================================================================
import os
import secrets

from django.conf import settings
from django.contrib.auth import get_user_model
from django.template.defaultfilters import slugify

from taiga.external_apps.models import Application, ApplicationToken
from taiga.projects.custom_attributes.models import IssueCustomAttribute
from taiga.projects.models import IssueStatus, Membership, Project
from taiga.users.models import Role

U = get_user_model()


def log(msg):
    print("BOOTSTRAP: " + msg)


ADMIN_USERNAME = os.environ.get("ADMIN_USERNAME", "admin")
ADMIN_EMAIL = os.environ.get("ADMIN_EMAIL", "admin@geidi.local")
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD")
BOT_USERNAME = os.environ.get("EDA_BOT_USERNAME", "eda-bot")
BOT_EMAIL = os.environ.get("EDA_BOT_EMAIL", "eda-bot@geidi.local")
BOT_PASSWORD = os.environ.get("EDA_BOT_PASSWORD")
PROJECT_NAME = os.environ.get("PROJECT_NAME", "Intake")
PROJECT_SLUG = os.environ.get("PROJECT_SLUG", "intake")
APP_NAME = os.environ.get("APP_NAME", "eda-bot-app")
APP_NEXT_URL = os.environ.get("APP_NEXT_URL", "https://eda.invalid/callback")

EDA_PERMS = ["view_project", "view_issues", "add_issue", "modify_issue", "comment_issue"]
# (name, order, is_closed). Done is the terminal/closed state. (Local had
# "Waiting on Customer" flagged closed — almost certainly a UI slip; we treat it
# as an open waiting state and make Done the closed one.)
DESIRED_STATUSES = [
    ("New/Untriaged", 1, False),
    ("Triaged", 2, False),
    ("In progress", 3, False),
    ("Waiting on Customer", 4, False),
    ("Done", 5, True),
]
CUSTOM_ATTRS = [
    ("source_mailbox", "text", "Mailbox the email arrived in (EDA provenance)."),
    ("classifier_confidence", "number", "EDA classifier confidence 0..1."),
    ("message_id", "text", "Source email Message-ID (EDA idempotency key)."),
]

# 1) Admin -------------------------------------------------------------------
admin, admin_created = U.objects.get_or_create(
    username=ADMIN_USERNAME,
    defaults={"email": ADMIN_EMAIL, "full_name": "GEIDI Admin"},
)
admin.is_active = True
admin.is_superuser = True
admin.is_staff = True
if ADMIN_PASSWORD:
    admin.set_password(ADMIN_PASSWORD)
elif admin_created:
    raise Exception("BOOTSTRAP-ERROR: ADMIN_PASSWORD is required to create a new admin")
admin.save()
log(f"admin username={admin.username} created={admin_created} superuser=True password_set={bool(ADMIN_PASSWORD)}")

# 2) EDA bot user ------------------------------------------------------------
bot, bot_created = U.objects.get_or_create(
    username=BOT_USERNAME,
    defaults={"email": BOT_EMAIL, "full_name": "EDA Bot"},
)
bot.is_active = True
bot.is_superuser = False
if bot_created:
    bot.set_password(BOT_PASSWORD or secrets.token_urlsafe(30))
bot.save()
log(f"eda-bot username={bot.username} id={bot.id} created={bot_created}")

# 3) Project ----------------------------------------------------------------
# Taiga's project-creation signal auto-applies the default template
# (DEFAULT_PROJECT_TEMPLATE = "scrum"): standard issue statuses, priorities
# (Low/Normal/High), severities, and the 6 default roles. So we do NOT call
# apply_to_project (that would duplicate them). We reconcile statuses to the
# Intake set below; priorities/severities/roles are already what the EDA
# mapping expects.
project, project_created = Project.objects.get_or_create(
    slug=PROJECT_SLUG,
    defaults={
        "name": PROJECT_NAME,
        "owner": admin,
        "description": "EDA intake queue",
        "is_private": True,
    },
)
log(f"project slug={project.slug} id={project.id} created={project_created} private={project.is_private}")

# 4) Issue statuses — reconcile to exactly the Intake set --------------------
name_to_status = {}
for name, order, is_closed in DESIRED_STATUSES:
    st, _ = IssueStatus.objects.get_or_create(
        project=project,
        name=name,
        defaults={"slug": slugify(name), "order": order, "is_closed": is_closed, "color": "#999999"},
    )
    changed = False
    if not st.slug:
        st.slug = slugify(name); changed = True
    if st.order != order:
        st.order = order; changed = True
    if st.is_closed != is_closed:
        st.is_closed = is_closed; changed = True
    if changed:
        st.save()
    name_to_status[name] = st
project.default_issue_status = name_to_status["New/Untriaged"]
project.save()
removed = IssueStatus.objects.filter(project=project).exclude(name__in=list(name_to_status)).delete()
log(f"issue statuses={list(name_to_status)} default=New/Untriaged removed_template_defaults={removed[0]}")

# 5) EDA provenance custom attributes ----------------------------------------
for i, (name, typ, desc) in enumerate(CUSTOM_ATTRS, start=1):
    IssueCustomAttribute.objects.get_or_create(
        project=project,
        name=name,
        defaults={"type": typ, "description": desc, "order": i},
    )
log(f"issue custom-attributes={[c[0] for c in CUSTOM_ATTRS]}")

# 6) EDA Integration role (least privilege) ----------------------------------
role, role_created = Role.objects.get_or_create(
    project=project,
    slug="eda-integration",
    defaults={"name": "EDA Integration", "order": 10, "computable": True},
)
if set(role.permissions or []) != set(EDA_PERMS) or not role.computable:
    role.permissions = EDA_PERMS
    role.computable = True
    role.save()
log(f"role 'EDA Integration' id={role.id} perms={role.permissions}")

# 7) Memberships -------------------------------------------------------------
m, m_created = Membership.objects.get_or_create(
    project=project, user=bot, defaults={"role": role, "is_admin": False}
)
if m.role_id != role.id:
    m.role = role; m.save()
log(f"membership eda-bot role={role.name} created={m_created}")

admin_role = (
    Role.objects.filter(project=project, name="Product Owner").first()
    or Role.objects.filter(project=project).first()
)
_, am_created = Membership.objects.get_or_create(
    project=project, user=admin, defaults={"role": admin_role, "is_admin": True}
)
log(f"membership admin role={admin_role.name if admin_role else None} created={am_created}")

# 8) D-7 hardening -----------------------------------------------------------
project.is_private = True
project.anon_permissions = []
project.public_permissions = []
project.save()
log(
    "hardening private=True anon_perms=[] public_perms=[] "
    f"PUBLIC_REGISTER_ENABLED={getattr(settings, 'PUBLIC_REGISTER_ENABLED', None)}"
)

# 9) Application + non-expiring token ----------------------------------------
app, _ = Application.objects.get_or_create(name=APP_NAME, defaults={"next_url": APP_NEXT_URL})
at, at_created = ApplicationToken.objects.get_or_create(user=bot, application=app)
if not at.token:
    at.generate_token()
    at.save()
log(f"application name={app.name} id={app.id} token={'created' if at_created else 'reused'}")

# The one secret line — captured by the wrapper into .env, never displayed.
print("__BOOTSTRAP_SECRET__ EDA_BOT_APP_TOKEN=" + at.token)
log("DONE")
