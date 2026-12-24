import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    BookOpen, Search, CheckCircle2, Lightbulb, ArrowRight, Compass, RotateCcw, List, Shield
} from 'lucide-react';
import DashboardLayout from '../../components/DashboardLayout';
import { TUTORIAL_CATEGORIES, TUTORIAL_GUIDES, TutorialCategory, TutorialGuide } from '../../data/tutorialContent';
import { requestTutorialReplay } from '../../components/tutorial/tutorialState';
import { useToast } from '../../context/ToastContext';

const TutorialCentre: React.FC = () => {
    const navigate = useNavigate();
    const { showToast } = useToast();
    const [search, setSearch] = useState('');
    const [selectedCategory, setSelectedCategory] = useState<'All' | TutorialCategory>('All');
    const [selectedGuideId, setSelectedGuideId] = useState<string>(TUTORIAL_GUIDES[0].id);

    const userRole = (localStorage.getItem('user_role') || '').trim().toLowerCase();
    const userPermissions = useMemo<Record<string, any>>(() => {
        try { return JSON.parse(localStorage.getItem('user_permissions') || '{}'); } catch { return {}; }
    }, []);

    const canAccessGuideAction = (guide: TutorialGuide): boolean => {
        if (!guide.desktopPath) return false;
        if (userRole === 'superadmin') return true;
        if (guide.adminOnly) return userRole === 'admin' && Boolean(userPermissions.view_audit_logs || userPermissions.manage_sessions);
        if (!guide.requiredPermissions || guide.requiredPermissions.length === 0) return true;
        if (userRole === 'admin') return true;
        return guide.requiredPermissions.some((key) => Boolean(userPermissions[key]));
    };

    const filteredGuides = useMemo(() => {
        const q = search.trim().toLowerCase();
        return TUTORIAL_GUIDES.filter((g) => {
            if (selectedCategory !== 'All' && g.category !== selectedCategory) return false;
            if (!q) return true;
            return (
                g.title.toLowerCase().includes(q) ||
                g.summary.toLowerCase().includes(q) ||
                g.category.toLowerCase().includes(q) ||
                g.steps.some((s) => s.toLowerCase().includes(q)) ||
                g.keywords.some((k) => k.toLowerCase().includes(q))
            );
        });
    }, [search, selectedCategory]);

    const activeGuide = useMemo(() => {
        return filteredGuides.find((g) => g.id === selectedGuideId) || filteredGuides[0] || null;
    }, [filteredGuides, selectedGuideId]);

    const handleReplayWalkthrough = () => {
        requestTutorialReplay();
        showToast('Interactive MAKE walkthrough scheduled! Opening Place Order...', 'info');
        setTimeout(() => {
            navigate('/make/place-order');
            window.location.reload();
        }, 500);
    };

    return (
        <DashboardLayout title="Tutorial Centre">
            <div style={{ maxWidth: '1180px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                {/* Header & Search */}
                <section style={{
                    background: 'var(--card-bg)',
                    border: '1px solid var(--border-color)',
                    borderRadius: '14px',
                    padding: '1.35rem 1.5rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '1rem',
                }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '1rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
                            <div style={{
                                width: '42px', height: '42px', borderRadius: '12px',
                                background: 'rgba(249,115,22,0.12)', color: 'var(--accent-color)',
                                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                            }}>
                                <BookOpen size={22} />
                            </div>
                            <div>
                                <h2 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                                    LE-SOFT Tutorial Centre
                                </h2>
                                <p style={{ margin: '0.2rem 0 0', fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
                                    Step-by-step operational guides for MAKE orders, requisitions, payments, approvals, quotations, and account security.
                                </p>
                            </div>
                        </div>

                        <button
                            type="button"
                            onClick={handleReplayWalkthrough}
                            style={{
                                display: 'inline-flex', alignItems: 'center', gap: '0.45rem',
                                padding: '0.55rem 1rem', borderRadius: '9px',
                                border: '1px solid rgba(249,115,22,0.35)',
                                background: 'rgba(249,115,22,0.08)', color: 'var(--accent-color)',
                                fontWeight: 600, fontSize: '0.84rem', cursor: 'pointer',
                            }}
                        >
                            <Compass size={16} /> Replay Interactive MAKE Tour <RotateCcw size={14} />
                        </button>
                    </div>

                    {/* Search Bar */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center' }}>
                        <div style={{
                            flex: '1 1 280px', display: 'flex', alignItems: 'center', gap: '0.6rem',
                            padding: '0.62rem 0.95rem', borderRadius: '10px',
                            border: '1px solid var(--border-color)', background: 'var(--input-bg)',
                        }}>
                            <Search size={17} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                            <input
                                type="search"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder="Search tutorials by topic, workflow, or keyword (e.g. payment, approval, password, ledger)..."
                                aria-label="Search tutorials"
                                style={{
                                    width: '100%', border: 'none', outline: 'none', background: 'transparent',
                                    color: 'var(--text-primary)', fontSize: '0.9rem',
                                }}
                            />
                        </div>
                        <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', fontWeight: 600 }}>
                            Showing {filteredGuides.length} of {TUTORIAL_GUIDES.length} guides
                        </span>
                    </div>

                    {/* Category Filter Pills */}
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }} role="tablist" aria-label="Tutorial categories">
                        {(['All', ...TUTORIAL_CATEGORIES] as const).map((cat) => {
                            const active = selectedCategory === cat;
                            return (
                                <button
                                    key={cat}
                                    type="button"
                                    role="tab"
                                    aria-selected={active}
                                    onClick={() => setSelectedCategory(cat)}
                                    style={{
                                        padding: '0.42rem 0.85rem', borderRadius: '999px',
                                        border: active ? '1px solid var(--accent-color)' : '1px solid var(--border-color)',
                                        background: active ? 'var(--accent-color)' : 'var(--input-bg)',
                                        color: active ? '#fff' : 'var(--text-secondary)',
                                        fontWeight: 600, fontSize: '0.79rem', cursor: 'pointer',
                                        transition: 'all 0.15s',
                                    }}
                                >
                                    {cat}
                                </button>
                            );
                        })}
                    </div>
                </section>

                {/* Table of Contents + Guide Detail */}
                <div style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(250px, 330px) minmax(0, 1fr)',
                    gap: '1.25rem',
                    alignItems: 'start',
                }}>
                    {/* TOC Sidebar */}
                    <aside
                        aria-label="Tutorial table of contents"
                        style={{
                            background: 'var(--card-bg)',
                            border: '1px solid var(--border-color)',
                            borderRadius: '14px',
                            padding: '0.85rem',
                            maxHeight: '72vh',
                            overflowY: 'auto',
                        }}
                    >
                        <div style={{
                            display: 'flex', alignItems: 'center', gap: '0.45rem',
                            padding: '0.35rem 0.55rem 0.7rem',
                            borderBottom: '1px solid var(--border-color)',
                            marginBottom: '0.55rem',
                            fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase',
                            letterSpacing: '0.05em', color: 'var(--text-secondary)',
                        }}>
                            <List size={14} /> Table of Contents
                        </div>

                        {filteredGuides.length === 0 ? (
                            <div style={{ padding: '1.25rem 0.75rem', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '0.85rem' }}>
                                No tutorials matched your search. Try a different keyword.
                            </div>
                        ) : (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                                {filteredGuides.map((guide) => {
                                    const isSelected = activeGuide?.id === guide.id;
                                    return (
                                        <button
                                            key={guide.id}
                                            type="button"
                                            onClick={() => setSelectedGuideId(guide.id)}
                                            style={{
                                                textAlign: 'left',
                                                width: '100%',
                                                padding: '0.62rem 0.75rem',
                                                borderRadius: '10px',
                                                border: isSelected ? '1px solid var(--accent-color)' : '1px solid transparent',
                                                background: isSelected ? 'rgba(249,115,22,0.1)' : 'transparent',
                                                color: isSelected ? 'var(--accent-color)' : 'var(--text-primary)',
                                                cursor: 'pointer',
                                                display: 'flex',
                                                alignItems: 'flex-start',
                                                gap: '0.55rem',
                                            }}
                                        >
                                            <span style={{
                                                minWidth: '22px', height: '22px', borderRadius: '6px',
                                                background: isSelected ? 'var(--accent-color)' : 'var(--input-bg)',
                                                color: isSelected ? '#fff' : 'var(--text-secondary)',
                                                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                                fontSize: '0.72rem', fontWeight: 700, flexShrink: 0, marginTop: '1px',
                                            }}>
                                                {guide.number}
                                            </span>
                                            <span style={{ display: 'flex', flexDirection: 'column', gap: '2px', minWidth: 0 }}>
                                                <strong style={{ fontSize: '0.84rem', lineHeight: 1.3 }}>{guide.title}</strong>
                                                <small style={{ fontSize: '0.72rem', color: 'var(--text-secondary)' }}>{guide.category}</small>
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </aside>

                    {/* Active Guide Reader */}
                    <article style={{
                        background: 'var(--card-bg)',
                        border: '1px solid var(--border-color)',
                        borderRadius: '14px',
                        padding: '1.6rem',
                        minWidth: 0,
                    }}>
                        {!activeGuide ? (
                            <div style={{ padding: '2.5rem', textAlign: 'center', color: 'var(--text-secondary)' }}>
                                Select a guide from the table of contents to view step-by-step instructions.
                            </div>
                        ) : (
                            <>
                                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', marginBottom: '1rem' }}>
                                    <div>
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.45rem' }}>
                                            <span style={{
                                                fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em',
                                                padding: '2px 9px', borderRadius: '999px',
                                                background: 'rgba(249,115,22,0.12)', color: 'var(--accent-color)',
                                            }}>
                                                Guide #{activeGuide.number} · {activeGuide.category}
                                            </span>
                                            <span style={{
                                                fontSize: '0.72rem', fontWeight: 600,
                                                padding: '2px 9px', borderRadius: '999px',
                                                background: 'var(--input-bg)', color: 'var(--text-secondary)',
                                                border: '1px solid var(--border-color)',
                                                display: 'inline-flex', alignItems: 'center', gap: '4px',
                                            }}>
                                                <Shield size={11} /> {activeGuide.audience}
                                            </span>
                                        </div>
                                        <h3 style={{ margin: 0, fontSize: '1.35rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                                            {activeGuide.title}
                                        </h3>
                                        <p style={{ margin: '0.4rem 0 0', fontSize: '0.9rem', color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                                            {activeGuide.summary}
                                        </p>
                                    </div>

                                    {canAccessGuideAction(activeGuide) && activeGuide.desktopPath && (
                                        <button
                                            type="button"
                                            onClick={() => navigate(activeGuide.desktopPath!)}
                                            style={{
                                                display: 'inline-flex', alignItems: 'center', gap: '0.45rem',
                                                padding: '0.6rem 1.05rem', borderRadius: '9px', border: 'none',
                                                background: 'var(--accent-color)', color: '#fff',
                                                fontWeight: 600, fontSize: '0.84rem', cursor: 'pointer', flexShrink: 0,
                                            }}
                                        >
                                            {activeGuide.desktopLabel || 'Open Section'} <ArrowRight size={15} />
                                        </button>
                                    )}
                                </div>

                                <hr style={{ border: 'none', borderTop: '1px solid var(--border-color)', margin: '1rem 0 1.25rem' }} />

                                <h4 style={{ margin: '0 0 0.85rem', fontSize: '0.85rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-secondary)' }}>
                                    Step-by-Step Instructions
                                </h4>
                                <ol style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                                    {activeGuide.steps.map((step, idx) => (
                                        <li key={idx} style={{
                                            display: 'flex', alignItems: 'flex-start', gap: '0.75rem',
                                            padding: '0.85rem 1rem', borderRadius: '10px',
                                            background: 'var(--input-bg)', border: '1px solid var(--border-color)',
                                        }}>
                                            <span style={{
                                                width: '24px', height: '24px', borderRadius: '50%',
                                                background: 'rgba(249,115,22,0.14)', color: 'var(--accent-color)',
                                                display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                                                fontWeight: 700, fontSize: '0.78rem', flexShrink: 0, marginTop: '1px',
                                            }}>
                                                {idx + 1}
                                            </span>
                                            <span style={{ fontSize: '0.9rem', lineHeight: 1.55, color: 'var(--text-primary)' }}>
                                                {step}
                                            </span>
                                        </li>
                                    ))}
                                </ol>

                                {activeGuide.tips.length > 0 && (
                                    <div style={{
                                        marginTop: '1.25rem', padding: '1rem 1.15rem', borderRadius: '10px',
                                        background: 'rgba(59,130,246,0.07)', border: '1px solid rgba(59,130,246,0.22)',
                                    }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', fontWeight: 700, fontSize: '0.84rem', color: '#2563eb', marginBottom: '0.45rem' }}>
                                            <Lightbulb size={16} /> Helpful Tips
                                        </div>
                                        <ul style={{ margin: 0, paddingLeft: '1.15rem', display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.86rem', color: 'var(--text-primary)', lineHeight: 1.5 }}>
                                            {activeGuide.tips.map((tip, i) => (
                                                <li key={i}>{tip}</li>
                                            ))}
                                        </ul>
                                    </div>
                                )}

                                {/* Prev / Next Guide Footer */}
                                <div style={{
                                    marginTop: '1.5rem', paddingTop: '1rem', borderTop: '1px solid var(--border-color)',
                                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap',
                                }}>
                                    {(() => {
                                        const idx = filteredGuides.findIndex((g) => g.id === activeGuide.id);
                                        const prev = idx > 0 ? filteredGuides[idx - 1] : null;
                                        const next = idx >= 0 && idx < filteredGuides.length - 1 ? filteredGuides[idx + 1] : null;
                                        return (
                                            <>
                                                <button
                                                    type="button"
                                                    disabled={!prev}
                                                    onClick={() => prev && setSelectedGuideId(prev.id)}
                                                    style={{
                                                        padding: '0.5rem 0.9rem', borderRadius: '8px',
                                                        border: '1px solid var(--border-color)', background: 'var(--input-bg)',
                                                        color: prev ? 'var(--text-primary)' : 'var(--text-secondary)',
                                                        opacity: prev ? 1 : 0.45, cursor: prev ? 'pointer' : 'not-allowed',
                                                        fontWeight: 600, fontSize: '0.82rem',
                                                    }}
                                                >
                                                    ← {prev ? prev.title : 'Start of list'}
                                                </button>
                                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '0.78rem', color: '#10b981', fontWeight: 600 }}>
                                                    <CheckCircle2 size={14} /> Guide {idx + 1} of {filteredGuides.length}
                                                </span>
                                                <button
                                                    type="button"
                                                    disabled={!next}
                                                    onClick={() => next && setSelectedGuideId(next.id)}
                                                    style={{
                                                        padding: '0.5rem 0.9rem', borderRadius: '8px',
                                                        border: '1px solid var(--border-color)', background: 'var(--input-bg)',
                                                        color: next ? 'var(--text-primary)' : 'var(--text-secondary)',
                                                        opacity: next ? 1 : 0.45, cursor: next ? 'pointer' : 'not-allowed',
                                                        fontWeight: 600, fontSize: '0.82rem',
                                                    }}
                                                >
                                                    {next ? next.title : 'End of list'} →
                                                </button>
                                            </>
                                        );
                                    })()}
                                </div>
                            </>
                        )}
                    </article>
                </div>
            </div>
        </DashboardLayout>
    );
};

export default TutorialCentre;
