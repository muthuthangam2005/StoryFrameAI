/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ProjectProvider } from './context/ProjectContext';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider } from './context/ToastContext';

import { HomePage } from './pages/public/HomePage';

const AboutPage = lazy(() => import('./pages/public/PublicInfoPages').then((m) => ({ default: m.AboutPage })));
const ContactPage = lazy(() => import('./pages/public/PublicInfoPages').then((m) => ({ default: m.ContactPage })));
const ExploreExamplesPage = lazy(() =>
  import('./pages/public/PublicInfoPages').then((m) => ({ default: m.ExploreExamplesPage })),
);
const FaqPage = lazy(() => import('./pages/public/PublicInfoPages').then((m) => ({ default: m.FaqPage })));
const FeaturesPage = lazy(() => import('./pages/public/PublicInfoPages').then((m) => ({ default: m.FeaturesPage })));
const HelpCenterPage = lazy(() =>
  import('./pages/public/PublicInfoPages').then((m) => ({ default: m.HelpCenterPage })),
);
const HowItWorksPage = lazy(() =>
  import('./pages/public/PublicInfoPages').then((m) => ({ default: m.HowItWorksPage })),
);
const PrivacyPage = lazy(() => import('./pages/public/PublicInfoPages').then((m) => ({ default: m.PrivacyPage })));
const TermsPage = lazy(() => import('./pages/public/PublicInfoPages').then((m) => ({ default: m.TermsPage })));
const SignInPage = lazy(() => import('./pages/public/AuthPages').then((m) => ({ default: m.SignInPage })));
const SignUpPage = lazy(() => import('./pages/public/AuthPages').then((m) => ({ default: m.SignUpPage })));
const NotFoundPage = lazy(() => import('./pages/public/NotFoundPage').then((m) => ({ default: m.NotFoundPage })));

const DashboardPage = lazy(() => import('./pages/studio/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const CreateStoryPage = lazy(() =>
  import('./pages/studio/CreateStoryPage').then((m) => ({ default: m.CreateStoryPage })),
);
const DocumentToStoryPage = lazy(() =>
  import('./pages/studio/DocumentToStoryPage').then((m) => ({ default: m.DocumentToStoryPage })),
);
const StoryEditorPage = lazy(() =>
  import('./pages/studio/StoryEditorPage').then((m) => ({ default: m.StoryEditorPage })),
);
const StoryboardStudioPage = lazy(() =>
  import('./pages/studio/StoryboardStudioPage').then((m) => ({ default: m.StoryboardStudioPage })),
);
const StoryImageStudioPage = lazy(() =>
  import('./pages/studio/StoryImageStudioPage').then((m) => ({ default: m.StoryImageStudioPage })),
);
const TextToAudioStudioPage = lazy(() =>
  import('./pages/studio/TextToAudioStudioPage').then((m) => ({ default: m.TextToAudioStudioPage })),
);
const FreeAudioGeneratorPage = lazy(() =>
  import('./pages/studio/FreeAudioGeneratorPage').then((m) => ({ default: m.FreeAudioGeneratorPage })),
);
const VideoStudioPage = lazy(() =>
  import('./pages/studio/VideoStudioPage').then((m) => ({ default: m.VideoStudioPage })),
);
const BookWorkspacePage = lazy(() =>
  import('./pages/studio/BookWorkspacePage').then((m) => ({ default: m.BookWorkspacePage })),
);
const MusicWorkspacePage = lazy(() =>
  import('./pages/studio/MusicWorkspacePage').then((m) => ({ default: m.MusicWorkspacePage })),
);
const MediaLibraryPage = lazy(() =>
  import('./pages/studio/MediaLibraryPage').then((m) => ({ default: m.MediaLibraryPage })),
);
const AccountProfilePage = lazy(() =>
  import('./pages/studio/WorkspacePages').then((m) => ({ default: m.AccountProfilePage })),
);
const ApiKeyVaultPage = lazy(() =>
  import('./pages/studio/WorkspacePages').then((m) => ({ default: m.ApiKeyVaultPage })),
);
const HelpFeedbackPage = lazy(() =>
  import('./pages/studio/WorkspacePages').then((m) => ({ default: m.HelpFeedbackPage })),
);
const MyProjectsPage = lazy(() =>
  import('./pages/studio/WorkspacePages').then((m) => ({ default: m.MyProjectsPage })),
);
const SettingsPage = lazy(() => import('./pages/studio/WorkspacePages').then((m) => ({ default: m.SettingsPage })));
const TemplatesPage = lazy(() => import('./pages/studio/WorkspacePages').then((m) => ({ default: m.TemplatesPage })));
const AdminPanelPage = lazy(() => import('./pages/studio/AdminPanelPage').then((m) => ({ default: m.AdminPanelPage })));
const AdminStockProvidersPage = lazy(() =>
  import('./pages/studio/AdminStockProvidersPage').then((m) => ({ default: m.AdminStockProvidersPage })),
);

function RouteLoadingFallback() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0B0F19] text-sm text-slate-500">
      Loading page...
    </div>
  );
}

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, authReady } = useAuth();
  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0B0F19] text-sm text-slate-500">
        Loading workspace...
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/signin" replace />;
  }
  return <>{children}</>;
}

function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { user, isAdmin, authReady } = useAuth();
  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-[#0B0F19] text-sm text-slate-500">
        Checking permissions...
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/signin" replace />;
  }
  if (!isAdmin) {
    return <Navigate to="/app" replace />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <ToastProvider>
          <AuthProvider>
            <ProjectProvider>
              <BrowserRouter>
                <Suspense fallback={<RouteLoadingFallback />}>
                  <Routes>
                    {/* Public Routes (12 Pages) */}
                    <Route path="/" element={<HomePage />} />
                    <Route path="/features" element={<FeaturesPage />} />
                    <Route path="/how-it-works" element={<HowItWorksPage />} />
                    <Route path="/examples" element={<ExploreExamplesPage />} />
                    <Route path="/about" element={<AboutPage />} />
                    <Route path="/help" element={<HelpCenterPage />} />
                    <Route path="/faq" element={<FaqPage />} />
                    <Route path="/privacy" element={<PrivacyPage />} />
                    <Route path="/terms" element={<TermsPage />} />
                    <Route path="/contact" element={<ContactPage />} />
                    <Route path="/signin" element={<SignInPage />} />
                    <Route path="/signup" element={<SignUpPage />} />

                    {/* Authenticated Studio Routes */}
                    <Route path="/app" element={<RequireAuth><DashboardPage /></RequireAuth>} />

                    {/* Primary Workspaces: Video, Book, Music */}
                    <Route path="/app/video" element={<RequireAuth><VideoStudioPage /></RequireAuth>} />
                    <Route path="/app/video/story" element={<RequireAuth><CreateStoryPage /></RequireAuth>} />
                    <Route path="/app/video/edit" element={<RequireAuth><StoryEditorPage /></RequireAuth>} />
                    <Route path="/app/video/scenes" element={<RequireAuth><StoryboardStudioPage /></RequireAuth>} />
                    <Route path="/app/video/audio" element={<RequireAuth><TextToAudioStudioPage /></RequireAuth>} />
                    <Route path="/app/video/export" element={<RequireAuth><VideoStudioPage /></RequireAuth>} />
                    <Route path="/app/book" element={<RequireAuth><BookWorkspacePage /></RequireAuth>} />
                    <Route path="/app/music" element={<RequireAuth><MusicWorkspacePage /></RequireAuth>} />

                    {/* Legacy / Sub-Mode Routes */}
                    <Route path="/app/create" element={<RequireAuth><CreateStoryPage /></RequireAuth>} />
                    <Route path="/app/document-to-story" element={<RequireAuth><DocumentToStoryPage /></RequireAuth>} />
                    <Route path="/app/editor" element={<RequireAuth><StoryEditorPage /></RequireAuth>} />
                    <Route path="/app/storyboard" element={<RequireAuth><StoryboardStudioPage /></RequireAuth>} />
                    <Route path="/app/comic" element={<Navigate to="/app/book" replace />} />
                    <Route path="/app/images" element={<RequireAuth><StoryImageStudioPage /></RequireAuth>} />
                    <Route path="/app/audio" element={<RequireAuth><TextToAudioStudioPage /></RequireAuth>} />
                    <Route path="/app/free-audio" element={<RequireAuth><FreeAudioGeneratorPage /></RequireAuth>} />

                    {/* Workspace & Account */}
                    <Route path="/app/media" element={<RequireAuth><MediaLibraryPage /></RequireAuth>} />
                    <Route path="/app/projects" element={<RequireAuth><MyProjectsPage /></RequireAuth>} />
                    <Route path="/app/templates" element={<RequireAuth><TemplatesPage /></RequireAuth>} />
                    <Route path="/app/vault" element={<RequireAuth><ApiKeyVaultPage /></RequireAuth>} />
                    <Route path="/app/settings" element={<RequireAuth><SettingsPage /></RequireAuth>} />
                    <Route path="/app/profile" element={<RequireAuth><AccountProfilePage /></RequireAuth>} />
                    <Route path="/app/help" element={<RequireAuth><HelpFeedbackPage /></RequireAuth>} />
                    <Route path="/app/admin" element={<RequireAdmin><AdminPanelPage /></RequireAdmin>} />
                    <Route path="/app/admin/stock-providers" element={<RequireAdmin><AdminStockProvidersPage /></RequireAdmin>} />

                    {/* 404 Not Found */}
                    <Route path="*" element={<NotFoundPage />} />
                  </Routes>
                </Suspense>
              </BrowserRouter>
            </ProjectProvider>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
