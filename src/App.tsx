/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ProjectProvider } from './context/ProjectContext';
import { ThemeProvider } from './context/ThemeContext';
import { ToastProvider } from './context/ToastContext';

import { HomePage } from './pages/public/HomePage';
import {
  AboutPage,
  ContactPage,
  ExploreExamplesPage,
  FaqPage,
  FeaturesPage,
  HelpCenterPage,
  HowItWorksPage,
  PrivacyPage,
  TermsPage,
} from './pages/public/PublicInfoPages';
import { SignInPage, SignUpPage } from './pages/public/AuthPages';

import { DashboardPage } from './pages/studio/DashboardPage';
import { CreateStoryPage } from './pages/studio/CreateStoryPage';
import { DocumentToStoryPage } from './pages/studio/DocumentToStoryPage';
import { StoryEditorPage } from './pages/studio/StoryEditorPage';
import { StoryboardStudioPage } from './pages/studio/StoryboardStudioPage';
import { StoryImageStudioPage } from './pages/studio/StoryImageStudioPage';
import { TextToAudioStudioPage } from './pages/studio/TextToAudioStudioPage';
import { FreeAudioGeneratorPage } from './pages/studio/FreeAudioGeneratorPage';
import { VideoStudioPage } from './pages/studio/VideoStudioPage';
import { BookWorkspacePage } from './pages/studio/BookWorkspacePage';
import { MusicWorkspacePage } from './pages/studio/MusicWorkspacePage';
import { MediaLibraryPage } from './pages/studio/MediaLibraryPage';
import { NotFoundPage } from './pages/public/NotFoundPage';
import {
  AccountProfilePage,
  ApiKeyVaultPage,
  HelpFeedbackPage,
  MyProjectsPage,
  SettingsPage,
  TemplatesPage,
} from './pages/studio/WorkspacePages';
import { AdminPanelPage } from './pages/studio/AdminPanelPage';
import { AdminStockProvidersPage } from './pages/studio/AdminStockProvidersPage';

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
              </BrowserRouter>
            </ProjectProvider>
          </AuthProvider>
        </ToastProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
