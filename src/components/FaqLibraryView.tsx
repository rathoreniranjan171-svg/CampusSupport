import React, { useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  FileUp,
  Plus,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { FAQ, Message, User } from '../types/domain';
import { BulkFaqUploadItem } from '../lib/apiClient';
import { formatTimestamp, isValidHttpUrl } from '../lib/utils';
import { CAMPUS_IMAGES, CategorySymbol, IllustratedImage } from './BrandAssets';

interface FaqLibraryViewProps {
  currentUser: User;
  faqs: FAQ[];
  messages: Message[];
  users: User[];
  onCreateFaq: (input: {
    question: string;
    answer: string;
    source_url: string | null;
    category: string;
    published?: boolean;
  }) => Promise<{ ok: boolean; error?: string; faq?: FAQ }>;
  onBulkUploadFaqs: (
    items: BulkFaqUploadItem[],
    publish: boolean
  ) => Promise<{ ok: boolean; count?: number; error?: string }>;
  onUpdateFaq: (
    faqId: string,
    input: {
      question: string;
      answer: string;
      source_url: string | null;
      category: string;
    }
  ) => Promise<{ ok: boolean; error?: string }>;
  onTogglePublish: (
    faqId: string,
    publish: boolean
  ) => Promise<{ ok: boolean; error?: string }>;
  onDeleteFaq: (faqId: string) => Promise<{ ok: boolean; error?: string }>;
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function parseFaqUploadContent(raw: string): {
  items: BulkFaqUploadItem[];
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { items: [], error: 'Select a JSON or CSV file or paste FAQ rows first.' };
  }

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { items?: unknown }).items)
        ? (parsed as { items: unknown[] }).items
        : null;
      if (!list || list.length === 0) {
        return { items: [], error: 'JSON must be a non-empty array of FAQ objects.' };
      }
      const items: BulkFaqUploadItem[] = list.map((row) => {
        const obj = (row ?? {}) as Record<string, unknown>;
        return {
          question: typeof obj.question === 'string' ? obj.question.trim() : '',
          answer: typeof obj.answer === 'string' ? obj.answer.trim() : '',
          source_url:
            typeof obj.source_url === 'string' && obj.source_url.trim()
              ? obj.source_url.trim()
              : null,
          category:
            typeof obj.category === 'string' && obj.category.trim()
              ? obj.category.trim()
              : 'General & Facilities',
          ...(typeof obj.published === 'boolean' ? { published: obj.published } : {}),
        };
      });
      return { items };
    } catch {
      return { items: [], error: 'Invalid JSON syntax. Check commas, quotes, and brackets.' };
    }
  }

  const lines = trimmed
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) {
    return { items: [], error: 'No CSV rows found.' };
  }

  const firstCols = parseCsvLine(lines[0]).map((c) => c.toLowerCase());
  const hasHeader = firstCols.includes('question') && firstCols.includes('answer');
  const qIdx = hasHeader ? firstCols.indexOf('question') : 0;
  const aIdx = hasHeader ? firstCols.indexOf('answer') : 1;
  const urlIdx = hasHeader ? firstCols.indexOf('source_url') : 2;
  const catIdx = hasHeader ? firstCols.indexOf('category') : 3;
  const pubIdx = hasHeader ? firstCols.indexOf('published') : 4;

  const dataLines = hasHeader ? lines.slice(1) : lines;
  if (dataLines.length === 0) {
    return { items: [], error: 'CSV header found, but no FAQ data rows follow it.' };
  }

  const items: BulkFaqUploadItem[] = dataLines.map((line) => {
    const cols = parseCsvLine(line);
    const rawPub = pubIdx >= 0 ? (cols[pubIdx] ?? '').toLowerCase() : '';
    const pubBool =
      rawPub === 'true' || rawPub === '1' || rawPub === 'yes'
        ? true
        : rawPub === 'false' || rawPub === '0' || rawPub === 'no'
        ? false
        : undefined;
    const rawUrl = urlIdx >= 0 ? (cols[urlIdx] ?? '').trim() : '';
    const rawCat = catIdx >= 0 ? (cols[catIdx] ?? '').trim() : '';
    return {
      question: (cols[qIdx] ?? '').trim(),
      answer: (cols[aIdx] ?? '').trim(),
      source_url: rawUrl || null,
      category: rawCat || 'General & Facilities',
      ...(pubBool !== undefined ? { published: pubBool } : {}),
    };
  });

  return { items };
}

export const FaqLibraryView: React.FC<FaqLibraryViewProps> = ({
  currentUser,
  faqs,
  messages,
  users,
  onCreateFaq,
  onBulkUploadFaqs,
  onUpdateFaq,
  onTogglePublish,
  onDeleteFaq,
}) => {
  const isStaffManager = currentUser.roles.staff || currentUser.roles.faq_admin;
  const [search, setSearch] = useState('');
  const [stateFilter, setStateFilter] = useState<'all' | 'published' | 'draft'>('all');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );
  const [isSaving, setIsSaving] = useState(false);
  const [busyFaqId, setBusyFaqId] = useState<string | null>(null);

  // Single FAQ Create / Edit Modal
  const [modalOpen, setModalOpen] = useState(false);
  const [editingFaq, setEditingFaq] = useState<FAQ | null>(null);
  const [formQuestion, setFormQuestion] = useState('');
  const [formAnswer, setFormAnswer] = useState('');
  const [formUrl, setFormUrl] = useState('');
  const [formCategory, setFormCategory] = useState('General & Facilities');
  const [formPublishNow, setFormPublishNow] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Bulk Upload FAQs Modal
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [uploadRawText, setUploadRawText] = useState('');
  const [uploadFileName, setUploadFileName] = useState<string | null>(null);
  const [uploadPublishNow, setUploadPublishNow] = useState(true);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);

  const visibleFaqs = faqs.filter((faq) => {
    if (!isStaffManager && !faq.published) return false;
    if (isStaffManager) {
      if (stateFilter === 'published' && !faq.published) return false;
      if (stateFilter === 'draft' && faq.published) return false;
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        faq.question.toLowerCase().includes(q) ||
        faq.answer.toLowerCase().includes(q) ||
        faq.id.toLowerCase().includes(q) ||
        faq.category.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const openCreateModal = () => {
    setEditingFaq(null);
    setFormQuestion('');
    setFormAnswer('');
    setFormUrl('');
    setFormCategory('General & Facilities');
    setFormPublishNow(false);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (faq: FAQ) => {
    setEditingFaq(faq);
    setFormQuestion(faq.question);
    setFormAnswer(faq.answer);
    setFormUrl(faq.source_url ?? '');
    setFormCategory(faq.category);
    setFormPublishNow(faq.published);
    setFormError(null);
    setModalOpen(true);
  };

  const openUploadModal = () => {
    setUploadRawText('');
    setUploadFileName(null);
    setUploadPublishNow(true);
    setUploadError(null);
    setUploadModalOpen(true);
  };

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadFileName(file.name);
    setUploadError(null);
    const text = await file.text();
    setUploadRawText(text);
  };

  const parsedUpload = uploadRawText.trim()
    ? parseFaqUploadContent(uploadRawText)
    : { items: [] as BulkFaqUploadItem[] };

  const handleBulkSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isUploading) return;
    const { items, error } = parseFaqUploadContent(uploadRawText);
    if (error || items.length === 0) {
      setUploadError(error ?? 'No valid FAQ rows found.');
      return;
    }
    if (items.length > 100) {
      setUploadError('Please upload at most 100 FAQs per batch.');
      return;
    }

    for (let i = 0; i < items.length; i++) {
      const row = items[i];
      const idxLabel = `Row ${i + 1}`;
      if (row.question.length < 5 || row.question.length > 300) {
        setUploadError(`${idxLabel}: Question must be between 5 and 300 characters.`);
        return;
      }
      if (row.answer.length < 1 || row.answer.length > 2000) {
        setUploadError(`${idxLabel}: Answer must be between 1 and 2000 characters.`);
        return;
      }
      if (row.source_url && !isValidHttpUrl(row.source_url)) {
        setUploadError(`${idxLabel}: Source URL must start with http:// or https://.`);
        return;
      }
      const willPublish =
        typeof row.published === 'boolean' ? row.published : uploadPublishNow;
      if (willPublish && (!row.source_url || !isValidHttpUrl(row.source_url))) {
        setUploadError(
          `${idxLabel}: A valid http:// or https:// source URL is required to publish.`
        );
        return;
      }
    }

    setIsUploading(true);
    setUploadError(null);
    const res = await onBulkUploadFaqs(items, uploadPublishNow);
    setIsUploading(false);

    if (!res.ok) {
      setUploadError(res.error ?? 'Could not upload FAQs.');
      return;
    }

    setUploadModalOpen(false);
    setFeedback({
      type: 'success',
      text: `Uploaded ${res.count ?? items.length} FAQ${(res.count ?? items.length) === 1 ? '' : 's'}${uploadPublishNow ? ' and published immediately' : ' as drafts'}.`,
    });
  };

  const handleSaveForm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSaving) return;
    const q = formQuestion.trim();
    const a = formAnswer.trim();
    const u = formUrl.trim();

    if (q.length < 5 || q.length > 300) {
      setFormError('Question must be between 5 and 300 characters.');
      return;
    }
    if (a.length < 1 || a.length > 2000) {
      setFormError('Answer must be between 1 and 2000 characters.');
      return;
    }
    if (u && (u.length > 2048 || !isValidHttpUrl(u))) {
      setFormError('Source URL must start with http:// or https:// (up to 2048 characters).');
      return;
    }
    if ((editingFaq?.published || (!editingFaq && formPublishNow)) && !u) {
      setFormError('Published FAQs require a valid http:// or https:// source URL.');
      return;
    }

    setIsSaving(true);
    setFormError(null);
    if (editingFaq) {
      const res = await onUpdateFaq(editingFaq.id, {
        question: q,
        answer: a,
        source_url: u || null,
        category: formCategory.trim() || 'General',
      });
      setIsSaving(false);
      if (!res.ok) {
        setFormError(res.error ?? 'Could not update FAQ.');
        return;
      }
      setFeedback({ type: 'success', text: `FAQ ${editingFaq.id} saved and updated.` });
    } else {
      const res = await onCreateFaq({
        question: q,
        answer: a,
        source_url: u || null,
        category: formCategory.trim() || 'General',
        published: formPublishNow,
      });
      setIsSaving(false);
      if (!res.ok) {
        setFormError(res.error ?? 'Could not create FAQ.');
        return;
      }
      setFeedback({
        type: 'success',
        text: formPublishNow
          ? `FAQ ${res.faq?.id ?? ''} created and published immediately.`
          : `Draft FAQ ${res.faq?.id ?? ''} saved as unpublished. Publish when ready.`,
      });
    }
    setModalOpen(false);
  };

  const handlePublishToggle = async (faq: FAQ) => {
    if (busyFaqId) return;
    const nextPublish = !faq.published;

    if (nextPublish && (!faq.source_url || !isValidHttpUrl(faq.source_url))) {
      setFeedback({
        type: 'error',
        text: `Cannot publish ${faq.id} without a valid http:// or https:// source URL. Edit the draft to add a source link first.`,
      });
      return;
    }

    setBusyFaqId(faq.id);
    const res = await onTogglePublish(faq.id, nextPublish);
    setBusyFaqId(null);
    if (!res.ok) {
      setFeedback({
        type: 'error',
        text: res.error ?? 'Could not update publication status.',
      });
      return;
    }
    setFeedback({
      type: 'success',
      text: nextPublish
        ? `FAQ ${faq.id} published. It is immediately searchable on the next chat message.`
        : `FAQ ${faq.id} unpublished. It is immediately excluded from chat retrieval.`,
    });
  };

  const handleDelete = async (faq: FAQ) => {
    if (busyFaqId) return;
    setBusyFaqId(faq.id);
    const res = await onDeleteFaq(faq.id);
    setBusyFaqId(null);
    if (!res.ok) {
      setFeedback({
        type: 'error',
        text: res.error ?? 'Published or previously referenced FAQs cannot be hard-deleted; unpublish instead.',
      });
    } else {
      setFeedback({ type: 'success', text: `Draft FAQ ${faq.id} deleted.` });
    }
  };

  const getUserName = (id: string | null) =>
    users.find((u) => u.id === id)?.display_name ?? id ?? 'Staff';

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-6 space-y-6">
      {/* Header Spotlight Card */}
      <div className="glass-panel rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-8 p-6 flex flex-col justify-between gap-4">
          <div>
            <p className="text-xs font-medium text-[#2457C5] dark:text-[#6094FF] mb-1">
              {isStaffManager
                ? 'Help Desk Staff Knowledge Management'
                : 'Approved Campus Knowledge Base'}
            </p>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#172033] dark:text-[#F1F5F9]">
              FAQ Library
            </h1>
            <p className="text-sm text-[#5B6475] dark:text-[#94A3B8] mt-1.5 max-w-2xl">
              {isStaffManager
                ? 'Create, upload, edit, and publish campus FAQs. Only published FAQs with valid source URLs are visible to Campus Users and chat retrieval.'
                : 'Browse approved campus FAQs and inspect official reference sources across campus services.'}
            </p>
          </div>

          {isStaffManager && (
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={openCreateModal}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2457C5] hover:bg-[#1D4295] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors shadow-xs"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>New FAQ</span>
              </button>
              <button
                type="button"
                onClick={openUploadModal}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#2457C5] bg-white dark:bg-[#162033] hover:bg-[#EAF1FF] dark:hover:bg-[#172542] text-[#2457C5] dark:text-[#6094FF] text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
              >
                <Upload className="w-4 h-4" aria-hidden="true" />
                <span>Upload FAQs (JSON / CSV)</span>
              </button>
            </div>
          )}
        </div>

        <div className="lg:col-span-4 relative min-h-[140px] lg:min-h-[168px]">
          <IllustratedImage
            src={CAMPUS_IMAGES.libraryCard}
            alt="Colorful illustration of students studying in the campus library"
            className="w-full h-full object-cover"
            fallbackTitle="Campus Library FAQs"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-[#172033]/50 via-transparent to-transparent lg:bg-gradient-to-l lg:from-transparent lg:via-transparent lg:to-black/10"
          />
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 flex items-center justify-between gap-3 text-sm ${
            feedback.type === 'success'
              ? 'border-[#16856B]/30 bg-[#16856B]/10 text-[#16856B] dark:text-[#22A788]'
              : 'border-[#B42332]/40 bg-[#B42332]/10 text-[#B42332] dark:text-[#E54857]'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss notification"
            className="p-1 rounded hover:bg-black/5"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Search & Staff State Filters */}
      <div className="glass-panel rounded-2xl p-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-xl">
          <Search
            className="w-4 h-4 text-[#5B6475] dark:text-[#94A3B8] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search FAQs"
            placeholder="Search approved questions, answers, or FAQ ID..."
            className="w-full min-h-[44px] pl-10 pr-4 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#0B1120] text-sm text-[#172033] dark:text-[#F1F5F9] focus:outline-none focus:ring-2 focus:ring-[#2457C5]"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isStaffManager && (
            <div
              role="group"
              aria-label="Filter by publication status"
              className="inline-flex items-center p-1 rounded-xl bg-[#F5F7FB] dark:bg-[#0B1120] border border-[#DCE2EC] dark:border-[#243047]"
            >
              {(['all', 'published', 'draft'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setStateFilter(tab)}
                  className={`min-h-[36px] px-3 py-1 rounded-lg text-xs font-medium capitalize whitespace-nowrap transition-colors ${
                    stateFilter === tab
                      ? 'bg-white dark:bg-[#162033] text-[#2457C5] dark:text-[#6094FF] shadow-xs'
                      : 'text-[#5B6475] dark:text-[#94A3B8] hover:text-[#172033] dark:hover:text-[#F1F5F9]'
                  }`}
                >
                  {tab === 'draft' ? 'Drafts' : tab}
                </button>
              ))}
            </div>
          )}

          <span className="font-mono-tabular text-xs text-[#5B6475] dark:text-[#94A3B8]">
            {visibleFaqs.length} {visibleFaqs.length === 1 ? 'record' : 'records'}
          </span>
        </div>
      </div>

      {/* FAQ List */}
      {visibleFaqs.length === 0 ? (
        <div className="glass-panel rounded-2xl p-10 text-center max-w-xl mx-auto">
          <BookOpen
            className="w-8 h-8 text-[#5B6475] dark:text-[#94A3B8] mx-auto mb-3"
            aria-hidden="true"
          />
          <h2 className="font-display text-lg font-semibold text-[#172033] dark:text-[#F1F5F9] mb-1">
            {search ? 'No FAQs match your search' : 'No FAQs available yet'}
          </h2>
          <p className="text-sm text-[#5B6475] dark:text-[#94A3B8] mb-4">
            {search
              ? 'Try clearing your search query or switching filters.'
              : isStaffManager
              ? 'Create an FAQ or upload a JSON/CSV FAQ file, then publish entries to make them available in Chat.'
              : 'Help Desk Staff have not published any FAQs yet.'}
          </p>
          {search ? (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setStateFilter('all');
              }}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-white dark:bg-[#162033] text-sm font-medium"
            >
              Clear filters
            </button>
          ) : (
            isStaffManager && (
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={openCreateModal}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#2457C5] hover:bg-[#1D4295] text-white text-sm font-semibold inline-flex items-center gap-2"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>New FAQ</span>
                </button>
                <button
                  type="button"
                  onClick={openUploadModal}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-[#2457C5] text-[#2457C5] dark:text-[#6094FF] text-sm font-semibold inline-flex items-center gap-2"
                >
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  <span>Upload FAQs</span>
                </button>
              </div>
            )
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {visibleFaqs.map((faq) => {
            const isReferenced = messages.some((m) => m.faq_id === faq.id);

            return (
              <article
                key={faq.id}
                className="glass-panel rounded-2xl p-5 flex flex-col justify-between gap-4"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5B6475] dark:text-[#94A3B8] mb-2.5">
                    <div className="flex items-center gap-2.5">
                      <CategorySymbol category={faq.category} size="sm" />
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono-tabular font-semibold text-[#172033] dark:text-[#F1F5F9]">
                          {faq.id}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{faq.category}</span>
                      </div>
                    </div>
                    <span
                      className={`font-semibold ${
                        faq.published
                          ? 'text-[#16856B] dark:text-[#22A788]'
                          : 'text-[#A85D00] dark:text-[#E08A1E]'
                      }`}
                    >
                      {faq.published ? 'Published' : 'Draft (Unpublished)'}
                    </span>
                  </div>

                  <h2 className="font-display text-base sm:text-lg font-semibold text-[#172033] dark:text-[#F1F5F9] mb-2 leading-snug">
                    {faq.question}
                  </h2>

                  <p className="text-sm text-[#172033]/90 dark:text-[#F1F5F9]/90 leading-relaxed">
                    {faq.answer}
                  </p>
                </div>

                <div className="pt-3 border-t border-[#DCE2EC] dark:border-[#243047] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    {faq.source_url && isValidHttpUrl(faq.source_url) ? (
                      <a
                        href={faq.source_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-semibold text-[#2457C5] dark:text-[#6094FF] hover:underline"
                      >
                        <span>Official source link</span>
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                      </a>
                    ) : (
                      <span className="text-[#A85D00] dark:text-[#E08A1E]">
                        Draft missing source URL (required to publish)
                      </span>
                    )}

                    <span className="font-mono-tabular text-[#5B6475] dark:text-[#94A3B8]">
                      {faq.published_at ? `Published ${formatTimestamp(faq.published_at)}` : 'Unpublished'}
                    </span>
                  </div>

                  {isStaffManager && (
                    <div className="pt-2 border-t border-[#DCE2EC]/70 dark:border-[#243047]/70 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-[#5B6475] dark:text-[#94A3B8]">
                        Updated {formatTimestamp(faq.updated_at)} by {getUserName(faq.updated_by)}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => openEditModal(faq)}
                          className="min-h-[36px] px-2.5 py-1 rounded-lg border border-[#DCE2EC] dark:border-[#243047] text-xs font-medium text-[#172033] dark:text-[#F1F5F9] hover:border-[#2457C5] inline-flex items-center gap-1"
                        >
                          <Edit3 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Edit</span>
                        </button>

                        <button
                          type="button"
                          disabled={busyFaqId === faq.id}
                          onClick={() => handlePublishToggle(faq)}
                          className={`min-h-[36px] px-2.5 py-1 rounded-lg text-xs font-semibold inline-flex items-center gap-1 transition-colors disabled:opacity-60 ${
                            faq.published
                              ? 'border border-[#A85D00]/40 text-[#A85D00] dark:text-[#E08A1E] hover:bg-[#A85D00]/10'
                              : 'bg-[#2457C5] hover:bg-[#1D4295] text-white'
                          }`}
                        >
                          {faq.published ? (
                            <>
                              <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Unpublish</span>
                            </>
                          ) : (
                            <>
                              <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                              <span>Publish</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          disabled={busyFaqId === faq.id}
                          onClick={() => handleDelete(faq)}
                          title={
                            isReferenced || faq.published
                              ? 'Published or cited FAQs cannot be hard-deleted'
                              : 'Delete draft FAQ'
                          }
                          className="min-h-[36px] px-2.5 py-1 rounded-lg border border-[#B42332]/30 text-xs font-medium text-[#B42332] dark:text-[#E54857] hover:bg-[#B42332]/10 disabled:opacity-60 inline-flex items-center gap-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Create / Edit FAQ Modal */}
      {modalOpen && isStaffManager && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="faq-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
        >
          <div className="w-full max-w-xl rounded-2xl bg-white dark:bg-[#111827] border border-[#DCE2EC] dark:border-[#243047] shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#DCE2EC] dark:border-[#243047] pb-3">
              <h2
                id="faq-modal-title"
                className="font-display text-lg font-semibold text-[#172033] dark:text-[#F1F5F9]"
              >
                {editingFaq ? `Edit FAQ (${editingFaq.id})` : 'Create new FAQ'}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close modal"
                className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg hover:bg-[#F5F7FB] dark:hover:bg-[#1E293B]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {formError && (
              <div
                role="alert"
                className="rounded-xl border border-[#B42332]/40 bg-[#B42332]/10 px-4 py-2.5 text-sm text-[#B42332] dark:text-[#E54857]"
              >
                {formError}
              </div>
            )}

            <form onSubmit={handleSaveForm} className="space-y-4">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="faq-q" className="text-sm font-medium">
                    Question (5–300 chars)
                  </label>
                  <span className="font-mono-tabular text-xs text-[#5B6475]">
                    {formQuestion.length} / 300
                  </span>
                </div>
                <input
                  id="faq-q"
                  type="text"
                  value={formQuestion}
                  onChange={(e) => setFormQuestion(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-[#F5F7FB] dark:bg-[#0B1120] text-sm focus:outline-none focus:ring-2 focus:ring-[#2457C5]"
                  placeholder="e.g. What are the winter library hours?"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="faq-a" className="text-sm font-medium">
                    Approved answer text (1–2000 chars)
                  </label>
                  <span className="font-mono-tabular text-xs text-[#5B6475]">
                    {formAnswer.length} / 2000
                  </span>
                </div>
                <textarea
                  id="faq-a"
                  rows={4}
                  value={formAnswer}
                  onChange={(e) => setFormAnswer(e.target.value)}
                  className="w-full px-3.5 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-[#F5F7FB] dark:bg-[#0B1120] text-sm focus:outline-none focus:ring-2 focus:ring-[#2457C5]"
                  placeholder="Enter exact approved text the chatbot is permitted to share..."
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label htmlFor="faq-url" className="block text-sm font-medium mb-1">
                    Source URL (required to publish, http/https)
                  </label>
                  <input
                    id="faq-url"
                    type="text"
                    value={formUrl}
                    onChange={(e) => setFormUrl(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-[#F5F7FB] dark:bg-[#0B1120] text-sm focus:outline-none focus:ring-2 focus:ring-[#2457C5]"
                    placeholder="https://campus.example.edu/..."
                  />
                </div>
                <div>
                  <label htmlFor="faq-cat" className="block text-sm font-medium mb-1">
                    Category
                  </label>
                  <input
                    id="faq-cat"
                    type="text"
                    value={formCategory}
                    onChange={(e) => setFormCategory(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-[#F5F7FB] dark:bg-[#0B1120] text-sm focus:outline-none focus:ring-2 focus:ring-[#2457C5]"
                  />
                </div>
              </div>

              {!editingFaq && (
                <label className="flex items-start gap-2.5 text-sm cursor-pointer select-none pt-1">
                  <input
                    type="checkbox"
                    checked={formPublishNow}
                    onChange={(e) => setFormPublishNow(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-[#DCE2EC] text-[#2457C5] focus:ring-[#2457C5]"
                  />
                  <span>
                    Publish immediately (requires a valid <code className="text-xs">http://</code> or{' '}
                    <code className="text-xs">https://</code> source URL)
                  </span>
                </label>
              )}

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[#2457C5] hover:bg-[#1D4295] disabled:opacity-60 text-white text-sm font-semibold"
                >
                  {isSaving
                    ? 'Saving...'
                    : editingFaq
                    ? 'Save changes'
                    : formPublishNow
                    ? 'Create & Publish'
                    : 'Save draft'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bulk Upload FAQs Modal */}
      {uploadModalOpen && isStaffManager && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="faq-upload-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs"
        >
          <div className="w-full max-w-2xl rounded-2xl bg-white dark:bg-[#111827] border border-[#DCE2EC] dark:border-[#243047] shadow-xl p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#DCE2EC] dark:border-[#243047] pb-3">
              <div className="flex items-center gap-2">
                <FileUp className="w-5 h-5 text-[#2457C5] dark:text-[#6094FF]" aria-hidden="true" />
                <h2
                  id="faq-upload-modal-title"
                  className="font-display text-lg font-semibold text-[#172033] dark:text-[#F1F5F9]"
                >
                  Upload & Publish FAQs
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setUploadModalOpen(false)}
                aria-label="Close upload modal"
                className="min-w-[40px] min-h-[40px] inline-flex items-center justify-center rounded-lg hover:bg-[#F5F7FB] dark:hover:bg-[#1E293B]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {uploadError && (
              <div
                role="alert"
                className="rounded-xl border border-[#B42332]/40 bg-[#B42332]/10 px-4 py-2.5 text-sm text-[#B42332] dark:text-[#E54857]"
              >
                {uploadError}
              </div>
            )}

            <form onSubmit={handleBulkSubmit} className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1.5" htmlFor="faq-upload-file">
                  Select a JSON or CSV file
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    id="faq-upload-file"
                    type="file"
                    accept=".json,.csv,application/json,text/csv"
                    onChange={handleFilePicked}
                    className="block w-full text-sm text-[#5B6475] file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-sm file:font-semibold file:bg-[#EAF1FF] file:text-[#2457C5] hover:file:bg-[#2457C5]/20 dark:file:bg-[#172542] dark:file:text-[#6094FF]"
                  />
                  {uploadFileName && (
                    <span className="text-xs text-[#16856B] dark:text-[#22A788] font-medium">
                      Loaded: {uploadFileName}
                    </span>
                  )}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="faq-upload-raw" className="text-sm font-medium">
                    Or paste JSON / CSV rows
                  </label>
                  <span className="font-mono-tabular text-xs text-[#5B6475] dark:text-[#94A3B8]">
                    {parsedUpload.error
                      ? 'Parse error'
                      : `${parsedUpload.items.length} FAQ${parsedUpload.items.length === 1 ? '' : 's'} detected`}
                  </span>
                </div>
                <textarea
                  id="faq-upload-raw"
                  rows={6}
                  value={uploadRawText}
                  onChange={(e) => {
                    setUploadRawText(e.target.value);
                    if (uploadError) setUploadError(null);
                  }}
                  placeholder={`CSV example:\nquestion,answer,source_url,category\n"What are the opening hours?","Open Mon-Fri 08:00-20:00.","https://campus.edu/hours","General & Facilities"\n\nOr JSON array:\n[{"question":"...","answer":"...","source_url":"https://...","category":"Library"}]`}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#DCE2EC] dark:border-[#243047] bg-[#F5F7FB] dark:bg-[#0B1120] text-xs font-mono-tabular focus:outline-none focus:ring-2 focus:ring-[#2457C5]"
                />
              </div>

              <label className="flex items-start gap-2.5 text-sm cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={uploadPublishNow}
                  onChange={(e) => setUploadPublishNow(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-[#DCE2EC] text-[#2457C5] focus:ring-[#2457C5]"
                />
                <span>
                  Publish uploaded FAQs immediately (requires a valid <code className="text-xs">http://</code> or{' '}
                  <code className="text-xs">https://</code> source URL for each row)
                </span>
              </label>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setUploadModalOpen(false)}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-[#DCE2EC] dark:border-[#243047] text-sm font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isUploading || parsedUpload.items.length === 0 || Boolean(parsedUpload.error)}
                  className="min-h-[44px] px-5 py-2 rounded-xl bg-[#2457C5] hover:bg-[#1D4295] disabled:opacity-60 text-white text-sm font-semibold inline-flex items-center gap-2"
                >
                  <Upload className="w-4 h-4" aria-hidden="true" />
                  <span>
                    {isUploading
                      ? 'Uploading...'
                      : uploadPublishNow
                      ? 'Upload & Publish'
                      : 'Upload as Drafts'}
                  </span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
