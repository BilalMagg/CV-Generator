import { Component, signal, inject, OnInit, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ApplicationService } from '@app/services/application.service';
import { ContactService } from '@app/services/contact.service';
import {
  ApplicationResponseDto,
  ApplicationStatus,
  ApplicationPriority,
  AttemptResponseDto,
  AttemptChannel,
  AttemptInitiatedBy,
  AttemptStatus,
  ContactSummaryDto,
  STATUS_LABELS,
  STATUS_COLORS,
  NEXT_STATUSES,
  PRIORITY_LABELS,
  PRIORITY_ORDER,
  PRIORITY_COLORS,
  attemptChannelFields,
  APPLY_SOURCES,
  INTERNSHIP_TYPES,
  WORK_TYPES,
  ATTEMPT_CHANNEL_LABELS,
  ATTEMPT_STATUS_LABELS,
} from '@app/models/application.model';
import { ContactDto, EmailMessageDto, ScheduleAttachmentRef } from '@app/models/mailbox.model';
import { ScheduleTemplateDto } from '@app/models/apply.model';
import { MailboxService } from '@app/services/mailbox.service';
import { AuthService } from '@app/services/auth.service';
import {
  extractTemplateVars,
  recipientGreeting,
  resolveTemplateVars,
  templateVarLabel,
  TemplateVarValues,
} from '@app/shared/template-vars';
import { CoverLetterDto, CoverLetterVersionDto, CvDocumentDto, CvVersionDto } from '@app/models/document.model';
import { CV_PICKER_FALLBACK_HINT } from '@app/shared/cv-options';
import { DocumentsService } from '@app/services/documents.service';
import { RefreshButtonComponent } from '@app/shared/components/refresh-button/refresh-button.component';
import { CompanyFieldComponent } from '@app/shared/components/company-field/company-field.component';
import { ConfirmService } from '@app/services/confirm.service';
import { UI_SELECT_COMPONENTS } from '@app/shared/components/ui/select/select.component';
import { DomainSelectComponent } from '@app/shared/components/domain-select';

const AUTO_TEMPLATE_TOKENS = new Set(['recipient_name', 'recipient_greeting', 'company_name', 'my_name', 'my_email']);

type AttemptForm = {
  channel: AttemptChannel;
  initiatedBy: AttemptInitiatedBy;
  subject: string;
  body: string;
  recipientName: string;
  recipientContact: string;
  coverLetterVersionId: string | null;
  cvVersionId: string | null;
};

@Component({
  selector: 'app-application-detail',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, RefreshButtonComponent, CompanyFieldComponent, DomainSelectComponent, ...UI_SELECT_COMPONENTS],
  templateUrl: './application-detail.component.html',
  styleUrl: './application-detail.component.scss',
})
export class ApplicationDetailComponent implements OnInit {
  private appService = inject(ApplicationService);
  private authSvc = inject(AuthService);
  private confirm = inject(ConfirmService);
  private contactApi = inject(ContactService);
  private documents = inject(DocumentsService);
  private mailbox = inject(MailboxService);
  private route = inject(ActivatedRoute);
  private router = inject(Router);

  application = signal<ApplicationResponseDto | null>(null);
  attempts = signal<AttemptResponseDto[]>([]);
  loading = signal(true);
  refreshing = signal(false);
  saving = signal(false);
  error = signal<string | null>(null);
  showStatusModal = signal(false);
  showEditModal = signal(false);
  showAttemptModal = signal(false);

  newStatus = signal<ApplicationStatus>('APPLIED');
  statusComment = signal('');
  statusDate = signal('');
  readonly interviewRoundPresets = [
    'HR interview',
    'Technical interview',
    'Logical / IQ test',
    'Manager interview',
    'Case study',
  ];
  editCompanyName = signal('');
  editPositionTitle = signal('');
  editOfferSource = signal('');
  editNotes = signal('');
  editInternshipType = signal('');
  editWorkType = signal('');
  editDomain = signal('');
  editPriority = signal<ApplicationPriority>('MEDIUM');
  readonly internshipTypes = INTERNSHIP_TYPES;
  readonly workTypes = WORK_TYPES;

  attemptForm = signal<AttemptForm>({
    channel: 'EMAIL_GMAIL',
    initiatedBy: 'USER',
    subject: '',
    body: '',
    recipientName: '',
    recipientContact: '',
    coverLetterVersionId: null,
    cvVersionId: null,
  });
  attemptError = signal<string | null>(null);
  sendingAttempt = signal(false);
  /** True when a Send-via-Gmail failed because of Gmail auth — modal offers a Connect button. */
  attemptReauth = signal(false);

  // Reapply: the previous attempt whose content pre-fills the form (null = plain log).
  reapplySource = signal<AttemptResponseDto | null>(null);
  attemptAttachments = signal<ScheduleAttachmentRef[]>([]);
  attemptAttUploading = signal(false);
  attemptAttError = signal<string | null>(null);

  // Email template picker (attempt modal)
  emailTemplates = signal<ScheduleTemplateDto[]>([]);
  private templatesLoaded = false;
  attemptTemplateId = signal('');
  attemptTemplateVars = signal<Record<string, string>>({});
  attemptTemplateGender = signal('');
  attemptTemplate = computed(
    () => this.emailTemplates().find(t => t.id === this.attemptTemplateId()) ?? null,
  );
  attemptTemplateVarFields = computed(() => {
    const t = this.attemptTemplate();
    if (!t) return [];
    return extractTemplateVars(t.subjectTemplate, t.bodyTemplate)
      .filter(tok => !AUTO_TEMPLATE_TOKENS.has(tok))
      .map(token => ({ token, label: templateVarLabel(token) }));
  });
  attemptTemplateUsesGreeting = computed(() => {
    const t = this.attemptTemplate();
    return !!t && extractTemplateVars(t.subjectTemplate, t.bodyTemplate).includes('recipient_greeting');
  });

  // Cover letter picker (attempt modal)
  coverLetters = signal<CoverLetterDto[]>([]);
  coverLetterOptions = computed(() =>
    this.coverLetters().flatMap(l =>
      l.versions.map(v => ({
        versionId: v.id,
        label: `${l.title} — v${v.versionNumber}`,
        company: l.companyName || 'General',
      })),
    ),
  );

  // Contact picker (attempt modal)
  suggestedContacts = signal<ContactSummaryDto[]>([]);
  selectedContactId = signal<string | null>(null);
  contactSearch = signal('');
  searchResults = signal<ContactSummaryDto[]>([]);
  searching = signal(false);
  showInlineCreate = signal(false);
  inlineName = signal('');
  inlineEmail = signal('');
  inlineCompany = signal('');
  inlineError = signal<string | null>(null);

  // Contact side panel
  panelOpen = signal(false);
  panelLoading = signal(false);
  panelContact = signal<ContactDto | null>(null);
  panelEmails = signal<EmailMessageDto[]>([]);
  panelApplications = signal<ApplicationResponseDto[]>([]);

  availableStatuses = computed(() => NEXT_STATUSES[this.application()?.status || 'SAVED'] || []);

  // Application attachments (right-column card)
  appAttachments = computed<ScheduleAttachmentRef[]>(() => this.application()?.attachments ?? []);
  attachmentsUploading = signal(false);
  attachmentError = signal<string | null>(null);

  // CV sent with this apply (optional, from the user's Documents CVs)
  cvDocuments = signal<CvDocumentDto[]>([]);
  docLoading = signal(false);
  private docLoaded = false;
  cvOptions = computed(() => {
    // CV-used pickers list ACTIVE versions only; fall back to all when none is active.
    const all = this.cvOptionsAll();
    if (this.cvOptionsOnlyActive()) return all.filter(o => o.isActive);
    return all.map(({ versionId, label }) => ({ versionId, label }));
  });
  cvOptionsAll = computed(() =>
    this.cvDocuments().flatMap(cv =>
      cv.versions.map(v => ({
        versionId: v.id,
        label: `${cv.title} — v${v.versionNumber}${v.label ? ` · ${v.label}` : ''}`,
        isActive: v.isActive,
      })),
    ),
  );
  cvOptionsOnlyActive = computed(() =>
    this.cvDocuments().some(cv => cv.versions.some(v => v.isActive)),
  );
  readonly cvPickerHint = CV_PICKER_FALLBACK_HINT;
  selectedCvValue = computed(() => this.application()?.cvVersionId ?? '');

  // From-Documents picker modal
  docsOpen = signal(false);
  docLetters = signal<CoverLetterDto[]>([]);
  docsTarget = signal<'app' | 'attempt'>('app');

  // Follow-up reminder (right-column card): presets relative to the applied date,
  // custom date, or cleared. A set deadline becomes a PENDING reminder on the Calendar.
  followUpPresets = [
    { label: '3 days', days: 3 },
    { label: '1 week', days: 7 },
    { label: '2 weeks', days: 14 },
    { label: '1 month', days: 30 },
  ];
  followUpSaving = signal(false);
  followUpError = signal<string | null>(null);
  customFollowUpDate = signal('');

  followUpDeadline = computed(() => this.application()?.followUpDate ?? null);
  followUpStatusLabel = computed(() => {
    const s = this.application()?.followUpStatus;
    return s === 'PENDING' ? 'Pending reply' : s === 'ACTIONED' ? 'Actioned' : 'Not set';
  });
  followUpOverdue = computed(() => {
    const d = this.followUpDeadline();
    if (!d) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return new Date(d) < today;
  });

  /** Target date-input value for a preset: applied date + offset days (falls back to today). */
  presetTarget(days: number): string {
    const base = this.application()?.appliedAt ? new Date(this.application()!.appliedAt!) : new Date();
    const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  async setFollowUp(dateInput: string) {
    const app = this.application();
    if (!app || this.followUpSaving()) return;
    this.followUpSaving.set(true);
    this.followUpError.set(null);
    try {
      const res = await this.appService.update(app.id, {
        followUpDate: dateInput ? new Date(dateInput + 'T12:00:00').toISOString() : undefined,
        clearFollowUp: !dateInput,
      });
      if (res.success && res.data) this.application.set(res.data);
      else this.followUpError.set(res.message || 'Failed to save follow-up');
    } catch {
      this.followUpError.set('Failed to save follow-up');
    } finally {
      this.followUpSaving.set(false);
    }
  }

  sortedAttempts = computed(() =>
    [...this.attempts()].sort((a, b) => b.attemptNumber - a.attemptNumber)
  );

  protected readonly STATUS_LABELS = STATUS_LABELS;
  protected readonly PRIORITY_LABELS = PRIORITY_LABELS;
  protected readonly PRIORITY_ORDER = PRIORITY_ORDER;
  protected readonly applySources = APPLY_SOURCES;
  protected readonly CHANNEL_LABELS = ATTEMPT_CHANNEL_LABELS;
  protected readonly ATTEMPT_STATUS_LABELS = ATTEMPT_STATUS_LABELS;
  protected readonly ALL_CHANNELS: AttemptChannel[] =
    Object.keys(ATTEMPT_CHANNEL_LABELS) as AttemptChannel[];
  protected readonly INITIATORS: AttemptInitiatedBy[] = ['USER', 'AI_AGENT', 'SCHEDULE'];
  protected readonly channelFields = computed(() => attemptChannelFields(this.attemptForm().channel));

  ngOnInit() {
    const id = this.route.snapshot.paramMap.get('id');
    if (id) this.loadApplication(id);
    void this.ensureDocumentsLoaded();
  }

  async loadApplication(id: string) {
    this.loading.set(true);
    try {
      const res = await this.appService.getById(id);
      if (res.success && res.data) {
        this.application.set(res.data);
        this.resetEditForm(res.data);
      } else {
        this.error.set(res.message || 'Failed to load');
      }
      const attRes = await this.appService.getAttempts(id);
      if (attRes.success && attRes.data) this.attempts.set(attRes.data);
    } catch { this.error.set('Failed to load'); }
    finally { this.loading.set(false); this.refreshing.set(false); }
  }

  onRefresh() {
    this.refreshing.set(true);
    const id = this.route.snapshot.paramMap.get('id');
    if (id) this.loadApplication(id);
  }

  resetEditForm(app: ApplicationResponseDto) {
    this.editCompanyName.set(app.companyName);
    this.editPositionTitle.set(app.positionTitle);
    this.editOfferSource.set(app.offerSource || '');
    this.editNotes.set(app.notes || '');
    this.editInternshipType.set(app.internshipType || '');
    this.editWorkType.set(app.workType || '');
    this.editDomain.set(app.domain || '');
    this.editPriority.set(app.priority || 'MEDIUM');
  }

  openStatusModal(presetStatus?: ApplicationStatus) {
    this.newStatus.set(presetStatus ?? this.availableStatuses()[0] ?? 'APPLIED');
    this.statusComment.set('');
    const d = new Date();
    this.statusDate.set(
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`,
    );
    this.showStatusModal.set(true);
  }
  closeStatusModal() { this.showStatusModal.set(false); }
  openEditModal() { const app = this.application(); if (app) this.resetEditForm(app); this.showEditModal.set(true); }
  closeEditModal() { this.showEditModal.set(false); }

  openAttemptModal() {
    const app = this.application();
    const list = this.sortedAttempts();
    const prev = list.find(a => a.status === 'SENT' && (!!a.subject || !!a.body))
      ?? list.find(a => !!a.subject || !!a.body);

    this.reapplySource.set(null);
    this.resetAttemptTemplate();
    this.attemptForm.set({
      channel: 'EMAIL_GMAIL',
      initiatedBy: 'USER',
      subject: prev?.subject?.trim() ? prev.subject : (app ? `Application – ${app.positionTitle}` : ''),
      body: prev?.body ?? '',
      recipientName: '',
      recipientContact: '',
      coverLetterVersionId: null,
      cvVersionId: app?.cvVersionId ?? null,
    });
    this.attemptError.set(null);
    this.attemptAttachments.set([]);
    this.attemptAttError.set(null);
    this.showAttemptModal.set(true);
    // Load company-matching suggestions for quick recipient selection.
    if (app) {
      this.appService.getSuggestedContacts(app.id)
        .then(res => { if (res.success && res.data) this.suggestedContacts.set(res.data); })
        .catch(() => { });
    }
    this.loadCoverLetters();
    void this.ensureTemplatesLoaded();
  }

  /**
   * Opens the attempt modal pre-filled from a previous attempt so the user can
   * tweak the CV / subject / body / attachments and save it as a NEW attempt.
   */
  openReapplyModal(source?: AttemptResponseDto) {
    const app = this.application();
    const list = this.sortedAttempts();
    const picked = source
      ?? list.find(a => a.status === 'SENT')
      ?? list[0];
    if (!picked || !app) { this.openAttemptModal(); return; }

    this.reapplySource.set(picked);
    this.resetAttemptTemplate();
    this.attemptForm.set({
      channel: picked.channel,
      initiatedBy: 'USER',
      subject: picked.subject ?? '',
      body: picked.body ?? '',
      recipientName: picked.recipientName ?? '',
      recipientContact: picked.recipientContact ?? '',
      coverLetterVersionId: picked.coverLetterVersionId ?? null,
      cvVersionId: picked.cvVersionId ?? app.cvVersionId ?? null,
    });
    // Prefer what this attempt actually carried; fall back to the application's files.
    this.attemptAttachments.set([...(picked.attachments ?? [])]);
    if (this.attemptAttachments().length === 0) this.attemptAttachments.set([...(app.attachments ?? [])]);
    this.attemptAttError.set(null);
    this.attemptError.set(null);
    this.showAttemptModal.set(true);

    // Seed the picker with the previous contact so it renders as a chip, then merge suggestions.
    this.resetPicker();
    this.selectedContactId.set(picked.contactId ?? null);
    const seed = picked.contact;
    this.suggestedContacts.set(seed ? [seed] : []);
    this.appService.getSuggestedContacts(app.id)
      .then(res => {
        if (!res.success || !res.data) return;
        this.suggestedContacts.set(seed && !res.data.some(c => c.id === seed.id) ? [seed, ...res.data] : res.data);
      })
      .catch(() => { });
    this.loadCoverLetters();
    void this.ensureTemplatesLoaded();
  }

  closeAttemptModal() {
    this.showAttemptModal.set(false);
    this.reapplySource.set(null);
    this.resetAttemptTemplate();
    this.attemptAttachments.set([]);
    this.attemptAttError.set(null);
    this.resetPicker();
  }

  onAttemptChannelChange(ch: AttemptChannel) {
    // Replace the form object so `channelFields` (a computed on attemptForm) re-evaluates.
    this.attemptForm.update(f => ({ ...f, channel: ch }));
  }

  async loadCoverLetters(): Promise<void> {
    try {
      const res = await this.documents.listCoverLetters();
      this.coverLetters.set(res.data ?? []);
    } catch {
      this.coverLetters.set([]);
    }
  }

  private async ensureTemplatesLoaded(): Promise<void> {
    if (this.templatesLoaded) return;
    this.templatesLoaded = true;
    try {
      const res = await this.mailbox.getScheduleTemplates();
      if (res.success && res.data) this.emailTemplates.set(res.data);
    } catch {
      this.templatesLoaded = false;
    }
  }

  private resetAttemptTemplate(): void {
    this.attemptTemplateId.set('');
    this.attemptTemplateVars.set({});
    this.attemptTemplateGender.set('');
  }

  onAttemptTemplateChange(id: string): void {
    this.attemptTemplateId.set(id || '');
    this.attemptTemplateVars.set({});
    this.attemptTemplateGender.set('');
    if (id) this.reResolveAttemptTemplate(true);
  }

  onAttemptTemplateVarChange(token: string, value: string): void {
    this.attemptTemplateVars.update(v => ({ ...v, [token]: value }));
    this.reResolveAttemptTemplate(false);
  }

  onAttemptTemplateGenderChange(gender: string): void {
    this.attemptTemplateGender.set(gender);
    this.reResolveAttemptTemplate(false);
  }

  onAttemptRecipientNameChange(name: string): void {
    this.attemptForm.update(f => ({ ...f, recipientName: name ?? '' }));
    if (this.attemptTemplate()) this.reResolveAttemptTemplate(false);
  }

  private resolveAttemptTemplateValues(): TemplateVarValues {
    const t = this.attemptTemplate();
    const d = (t?.variableDefaults ?? {}) as Record<string, string | undefined>;
    const vars = this.attemptTemplateVars();
    const user = this.authSvc.currentUser();
    const myName = `${user?.firstName ?? ''} ${user?.lastName ?? ''}`.trim();
    const recipientName = this.attemptForm().recipientName.trim();
    const app = this.application();
    const values: TemplateVarValues = {
      company_name: app?.companyName ?? '',
      company_description: '',
      recipient_name: recipientName,
      recipient_greeting: recipientGreeting(recipientName, this.attemptTemplateGender() || undefined),
      school: '',
      degree: '',
      research: '',
      offer_phrase: app?.positionTitle ? `votre offre de ${app.positionTitle}` : '',
      my_name: myName,
      my_email: user?.email ?? '',
      my_phone: '',
    };
    for (const f of this.attemptTemplateVarFields()) {
      values[f.token] = vars[f.token] ?? d[f.token] ?? '';
    }
    return values;
  }

  private reResolveAttemptTemplate(adoptCv: boolean): void {
    const t = this.attemptTemplate();
    if (!t) return;
    const d = (t.variableDefaults ?? {}) as Record<string, string | undefined>;
    const next: Record<string, string> = { ...this.attemptTemplateVars() };
    for (const f of this.attemptTemplateVarFields()) {
      if (!(f.token in next)) {
        next[f.token] = d[f.token] ?? '';
      }
    }
    this.attemptTemplateVars.set(next);
    const values = this.resolveAttemptTemplateValues();
    this.attemptForm.update(f => ({
      ...f,
      subject: resolveTemplateVars(t.subjectTemplate, values),
      body: resolveTemplateVars(t.bodyTemplate, values),
      cvVersionId: (adoptCv && t.cvVersionId) ? t.cvVersionId : f.cvVersionId,
    }));
  }

  private resetPicker() {
    this.selectedContactId.set(null);
    this.contactSearch.set('');
    this.searchResults.set([]);
    this.showInlineCreate.set(false);
    this.inlineName.set('');
    this.inlineEmail.set('');
    this.inlineCompany.set('');
    this.inlineError.set(null);
  }

  pickContact(c: ContactSummaryDto) {
    this.selectedContactId.set(c.id);
    const cfg = this.channelFields();
    const ch = this.attemptForm().channel;
    this.attemptForm.update(f => ({
      ...f,
      recipientName: cfg.recipientName ? (f.recipientName.trim() || c.name) : f.recipientName,
      recipientContact: (cfg.recipientContact && (ch === 'EMAIL_GMAIL' || ch === 'EMAIL_SMTP'))
        ? c.email : f.recipientContact,
    }));
    this.contactSearch.set('');
    this.searchResults.set([]);
    this.showInlineCreate.set(false);
    if (this.attemptTemplate()) this.reResolveAttemptTemplate(false);
  }

  clearContact() {
    this.selectedContactId.set(null);
  }

  async searchAllContacts() {
    const term = this.contactSearch().trim();
    if (term.length < 2) { this.searchResults.set([]); return; }
    this.searching.set(true);
    try {
      const res = await this.contactApi.getContacts({ search: term, pageSize: 8 });
      if (res.success && res.data) {
        this.searchResults.set(res.data.items.map(c => ({
          id: c.id, name: c.name, email: c.email,
          company: c.company, position: c.position, isFavorite: c.isFavorite,
        })));
      }
    } catch { }
    finally { this.searching.set(false); }
  }

  toggleInlineCreate() {
    this.showInlineCreate.update(v => !v);
    this.inlineError.set(null);
  }

  async createInlineContact() {
    const name = this.inlineName().trim();
    const email = this.inlineEmail().trim();
    this.inlineError.set(null);
    if (!name || !email) { this.inlineError.set('Name and email are required'); return; }
    try {
      const res = await this.contactApi.createContact({
        name, email,
        company: this.inlineCompany().trim() || undefined,
      });
      if (res.success && res.data) {
        this.pickContact({
          id: res.data.id, name: res.data.name, email: res.data.email,
          company: res.data.company, position: res.data.position, isFavorite: res.data.isFavorite,
        });
        this.suggestedContacts.update(list => list.some(c => c.id === res.data!.id)
          ? list
          : [...list, { id: res.data!.id, name: res.data!.name, email: res.data!.email, company: res.data!.company, position: res.data!.position, isFavorite: res.data!.isFavorite }]);
      } else {
        this.inlineError.set(res.message || 'Failed to create contact');
      }
    } catch (e: unknown) {
      const err = e as { error?: { message?: string }; message?: string };
      this.inlineError.set(err?.error?.message || err?.message || 'Failed to create contact');
    }
  }

  selectedContact = computed(() => {
    const id = this.selectedContactId();
    if (!id) return null;
    return this.suggestedContacts().find(c => c.id === id) ?? null;
  });

  async openContactPanel(attempt: AttemptResponseDto) {
    if (!attempt.contactId) return;
    this.panelOpen.set(true);
    this.panelLoading.set(true);
    this.panelContact.set(null);
    this.panelEmails.set([]);
    this.panelApplications.set([]);
    try {
      const [histRes, appsRes] = await Promise.all([
        this.contactApi.getContactHistory(attempt.contactId),
        this.appService.getApplicationsForContact(attempt.contactId).catch(() => null),
      ]);
      if (histRes.success && histRes.data) {
        this.panelContact.set(histRes.data.contact);
        this.panelEmails.set(histRes.data.emails || []);
      }
      if (appsRes?.success && appsRes.data) {
        this.panelApplications.set(appsRes.data.filter((a): a is ApplicationResponseDto => !!a));
      }
    } catch { }
    finally { this.panelLoading.set(false); }
  }

  closeContactPanel() { this.panelOpen.set(false); }

  async createAttempt(markSent: boolean) {
    const app = this.application();
    if (!app) return;
    const f = this.attemptForm();
    const cfg = this.channelFields();
    this.saving.set(true);
    this.attemptError.set(null);
    try {
      const res = await this.appService.createAttempt(app.id, {
        channel: f.channel,
        initiatedBy: f.initiatedBy,
        status: markSent ? 'SENT' : 'DRAFT',
        subject: cfg.subject ? (f.subject.trim() || undefined) : undefined,
        body: cfg.message ? (f.body.trim() || undefined) : undefined,
        recipientName: cfg.recipientName ? (f.recipientName.trim() || undefined) : undefined,
        recipientContact: cfg.recipientContact ? (f.recipientContact.trim() || undefined) : undefined,
        contactId: this.selectedContactId() ?? undefined,
        channelMetadataJson: ((f.channel === 'WEB_FORM' || f.channel === 'LINKEDIN_APPLY' || f.channel === 'INDEED_APPLY') && f.recipientContact.trim())
          ? JSON.stringify({ formUrl: f.recipientContact.trim() })
          : undefined,
        coverLetterVersionId: f.coverLetterVersionId ?? null,
        cvVersionId: f.cvVersionId ?? undefined,
        attachments: this.attemptAttachments().length > 0 ? this.attemptAttachments() : undefined,
        sentAt: markSent ? new Date().toISOString() : undefined,
      });
      if (res.success && res.data) {
        this.closeAttemptModal();
        await this.loadApplication(app.id);
      } else {
        this.attemptError.set(res.message || 'Failed to log attempt');
      }
    } catch { this.attemptError.set('Failed to log attempt'); }
    finally { this.saving.set(false); }
  }

  /** Sends the composed attempt email through Gmail; logs the attempt server-side. */
  async sendAttemptViaGmail() {
    const app = this.application();
    if (!app) return;
    const f = this.attemptForm();
    const email = f.recipientContact.trim();
    if (!email) {
      this.attemptError.set('A recipient email is required to send via Gmail');
      return;
    }
    this.sendingAttempt.set(true);
    this.attemptError.set(null);
    this.attemptReauth.set(false);
    try {
      const res = await this.appService.sendAttempt(app.id, {
        recipientContact: email,
        recipientName: f.recipientName.trim() || undefined,
        contactId: this.selectedContactId() ?? undefined,
        subject: f.subject.trim() || undefined,
        body: f.body.trim() || undefined,
        cvVersionId: f.cvVersionId ?? null,
        coverLetterVersionId: f.coverLetterVersionId ?? null,
        attachments: this.attemptAttachments().length > 0 ? this.attemptAttachments() : undefined,
      });
      if (res.success && res.data) {
        this.closeAttemptModal();
        await this.loadApplication(app.id);
      } else {
        this.attemptError.set(res.message || 'Failed to send email');
        this.attemptReauth.set(this.isReauthMessage(res.message));
      }
    } catch (err: any) {
      const msg = err?.error?.message || 'Failed to send email';
      this.attemptError.set(msg);
      this.attemptReauth.set(this.isReauthMessage(msg));
    } finally { this.sendingAttempt.set(false); }
  }

  /** Gmail auth failures offer the inline OAuth reconnect instead of Mailbox navigation. */
  private isReauthMessage(msg: string | null | undefined): boolean {
    return !!msg && /gmail session expired|reconnect gmail|reauth/i.test(msg);
  }

  /** Back to this application after the Google OAuth round-trip. */
  reauthConnectUrl(): string {
    const app = this.application();
    return `/api/gmail/connect?returnUrl=${encodeURIComponent(app ? `/applications/${app.id}` : '/applications')}`;
  }

  async setAttemptStatus(attempt: AttemptResponseDto, status: AttemptStatus, failureReason?: string) {
    const app = this.application();
    if (!app) return;
    try {
      await this.appService.updateAttempt(app.id, attempt.id, {
        status,
        failureReason,
        ...(status === 'SENT' && !attempt.sentAt ? { sentAt: new Date().toISOString() } : {}),
      });
      await this.loadApplication(app.id);
    } catch { }
  }

  async updateStatus() {
    const app = this.application();
    if (!app) return;
    this.saving.set(true);
    try {
      const dateStr = this.statusDate().trim();
      const res = await this.appService.updateStatus(app.id, {
        status: this.newStatus(),
        comment: this.statusComment() || undefined,
        changedAt: dateStr ? new Date(dateStr + 'T12:00:00').toISOString() : undefined,
      });
      if (res.success && res.data) this.application.set(res.data);
      this.closeStatusModal();
    } catch { } finally { this.saving.set(false); }
  }

  async saveEdit() {
    const app = this.application();
    if (!app) return;
    this.saving.set(true);
    try {
      const res = await this.appService.update(app.id, {
        companyName: this.editCompanyName(), positionTitle: this.editPositionTitle(),
        offerSource: this.editOfferSource() || undefined, notes: this.editNotes() || undefined,
        internshipType: this.editInternshipType().trim() || undefined,
        workType: this.editWorkType().trim() || undefined,
        domain: this.editDomain().trim() || undefined,
        priority: this.editPriority(),
      });
      if (res.success && res.data) this.application.set(res.data);
      this.closeEditModal();
    } catch { } finally { this.saving.set(false); }
  }

  async onDelete() {
    const app = this.application();
    if (!app || !(await this.confirm.confirm({ message: 'Delete this application?', variant: 'danger' }))) return;
    try { await this.appService.delete(app.id); this.router.navigate(['/applications/kanban']); }
    catch { }
  }

  getStatusLabel(s: string) { return STATUS_LABELS[s as ApplicationStatus] || s; }

  formatDate(d?: string | null) {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  }

  formatDateTime(d?: string | null) {
    if (!d) return '—';
    return new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  statusColor(s: string): string {
    return STATUS_COLORS[s as ApplicationStatus] ?? STATUS_COLORS.SAVED;
  }

  priorityColor(p?: string): string {
    return PRIORITY_COLORS[p as ApplicationPriority] ?? PRIORITY_COLORS.MEDIUM;
  }

  attachmentDownloadUrl(index: number): string {
    const app = this.application();
    return app ? `/api/applications/${app.id}/attachments/${index}/download` : '';
  }

  async onFilesSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length > 0) await this.uploadAttachments(files);
  }

  async uploadAttachments(files: File[]) {
    const app = this.application();
    if (!app || this.attachmentsUploading()) return;
    this.attachmentsUploading.set(true);
    this.attachmentError.set(null);
    try {
      const refs = await Promise.all(files.map(f => this.mailbox.uploadAttachment(f)));
      const failed = refs.find(r => !r.success || !r.data);
      if (failed) { this.attachmentError.set(failed.message || 'Upload failed'); return; }
      const next = [...(app.attachments ?? []), ...refs.map(r => r.data!)];
      const res = await this.appService.update(app.id, { attachments: next });
      if (res.success && res.data) {
        this.application.set(res.data);
      } else {
        this.attachmentError.set(res.message || 'Failed to save attachments');
      }
    } catch {
      this.attachmentError.set('Upload failed');
    } finally {
      this.attachmentsUploading.set(false);
    }
  }

  async removeAttachment(index: number) {
    const app = this.application();
    if (!app || this.attachmentsUploading()) return;
    this.attachmentError.set(null);
    try {
      const next = (app.attachments ?? []).filter((_, i) => i !== index);
      const res = await this.appService.update(app.id, { attachments: next });
      if (res.success && res.data) {
        this.application.set(res.data);
      } else {
        this.attachmentError.set(res.message || 'Failed to remove attachment');
      }
    } catch {
      this.attachmentError.set('Failed to remove attachment');
    }
  }

  formatBytes(bytes?: number): string {
    if (!bytes || bytes <= 0) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  // ── Attempt attachments (reapply modal working list) ────────────────────
  attemptAttachmentDownloadUrl(attempt: AttemptResponseDto, index: number): string {
    const app = this.application();
    return app ? `/api/applications/${app.id}/attempts/${attempt.id}/attachments/${index}/download` : '';
  }

  async onAttemptFilesSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length > 0) await this.uploadAttemptAttachments(files);
  }

  /** Uploads to MinIO and appends refs to the modal's working list (saved with the attempt). */
  async uploadAttemptAttachments(files: File[]) {
    if (this.attemptAttUploading()) return;
    this.attemptAttUploading.set(true);
    this.attemptAttError.set(null);
    try {
      const refs = await Promise.all(files.map(f => this.mailbox.uploadAttachment(f)));
      const failed = refs.find(r => !r.success || !r.data);
      if (failed) { this.attemptAttError.set(failed.message || 'Upload failed'); return; }
      this.attemptAttachments.update(list => [...list, ...refs.map(r => r.data!)]);
    } catch {
      this.attemptAttError.set('Upload failed');
    } finally {
      this.attemptAttUploading.set(false);
    }
  }

  removeAttemptAttachment(index: number) {
    this.attemptAttachments.update(list => list.filter((_, i) => i !== index));
  }

  // ── CV sent with this apply ─────────────────────────────────────────────
  async ensureDocumentsLoaded() {
    if (this.docLoaded || this.docLoading()) return;
    this.docLoading.set(true);
    try {
      const cvs = await this.documents.listCvs();
      if (cvs.success && cvs.data) this.cvDocuments.set(cvs.data);
      const letters = await this.documents.listCoverLetters();
      if (letters.success && letters.data) this.docLetters.set(letters.data);
      this.docLoaded = true;
    } catch {
    } finally {
      this.docLoading.set(false);
    }
  }

  /** Updates the application's CV version. '' clears it (sentinel Guid.Empty). */
  async setApplicationCv(value: string) {
    const app = this.application();
    if (!app) return;
    this.attachmentError.set(null);
    try {
      const res = await this.appService.update(app.id, {
        cvVersionId: value ? value : '00000000-0000-0000-0000-000000000000',
      });
      if (res.success && res.data) {
        this.application.set(res.data);
      } else {
        this.attachmentError.set(res.message || 'Failed to update CV');
      }
    } catch {
      this.attachmentError.set('Failed to update CV');
    }
  }

  // ── From-Documents picker ───────────────────────────────────────────────
  openDocsPicker(target: 'app' | 'attempt' = 'app') {
    this.docsTarget.set(target);
    void this.ensureDocumentsLoaded();
    this.docsOpen.set(true);
  }
  closeDocsPicker() { this.docsOpen.set(false); }

  docVersionLabel(v: CvVersionDto): string {
    const base = `v${v.versionNumber}`;
    return v.label ? `${base} · ${v.label}` : base;
  }

  async pickDocVersion(cv: CvDocumentDto, v: CvVersionDto) {
    const name = `${cv.title} — ${this.docVersionLabel(v)}.pdf`;
    const ok = await this.attachBlobAsFile(name, () => this.documents.getVersionFileBlob(v.id));
    if (ok) this.closeDocsPicker();
  }

  async pickLetterVersion(letter: CoverLetterDto, v: CoverLetterVersionDto) {
    const name = `${letter.title}${letter.companyName ? ` (${letter.companyName})` : ''} — v${v.versionNumber}.pdf`;
    const ok = await this.attachBlobAsFile(name, () => this.documents.getCoverLetterVersionFileBlob(v.id));
    if (ok) this.closeDocsPicker();
  }

  /** Fetches document bytes through the app's authenticated endpoint, uploads to
   *  MinIO via the mailbox attachment path, then persists the ref on the target
   *  (the application by default, or the attempt modal's working list). */
  private async attachBlobAsFile(fileName: string, fetchBlob: () => Promise<Blob>): Promise<boolean> {
    try {
      const blob = await fetchBlob();
      const file = new File([blob], fileName, { type: blob.type || 'application/pdf' });
      if (this.docsTarget() === 'attempt') {
        await this.uploadAttemptAttachments([file]);
      } else {
        await this.uploadAttachments([file]);
      }
      return true;
    } catch {
      const msg = `Could not load "${fileName}" from Documents`;
      if (this.docsTarget() === 'attempt') this.attemptAttError.set(msg);
      else this.attachmentError.set(msg);
      return false;
    }
  }
}
