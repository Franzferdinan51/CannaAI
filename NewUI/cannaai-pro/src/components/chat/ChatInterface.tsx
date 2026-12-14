'use client';

import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { getLogger } from '../../lib/logger-browser';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Bot,
  User,
  Send,
  Loader2,
  Mic,
  MicOff,
  Camera,
  Image as ImageIcon,
  FileText,
  Trash2,
  Download,
  Settings,
  Search,
  Plus,
  Menu,
  X,
  ChevronDown,
  ChevronUp,
  Clock,
  Brain,
  Zap,
  Eye,
  EyeOff,
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  AlertTriangle,
  CheckCircle,
  BarChart3,
  MessageSquare,
  Hash,
  Star,
  Archive,
  RefreshCw,
  Copy,
  Share,
  Bookmark,
  Filter,
  SlidersHorizontal
} from 'lucide-react';

import { ChatMessage } from './ChatMessage';
import { ChatInput } from './ChatInput';
import { ChatSidebar } from './ChatSidebar';
import { ChatTemplates } from './ChatTemplates';
import { ChatAnalytics } from './ChatAnalytics';
import { VoiceChat } from './VoiceChat';
import { ConversationManager } from './ConversationManager';
import { ChatSettings } from './ChatSettings';
import { useChat } from '../../hooks/useChat';
import { useLocalStorage } from '../../hooks/useLocalStorage';
import { useDebounce } from '../../hooks/useDebounce';
import { useKeyboardShortcuts } from '../../hooks/useKeyboardShortcuts';
import { useVoiceRecognition } from '../../hooks/useVoiceRecognition';
import { useSpeechSynthesis } from '../../hooks/useSpeechSynthesis';

import {
  ChatMessage as IChatMessage,
  ChatConversation,
  ChatTemplate,
  ChatSettings as IChatSettings,
  ChatAnalytics as IChatAnalytics,
  QuickResponse,
  FileAttachment,
  VoiceChatSettings,
  ChatNotification
} from './types';

import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Badge } from '../ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '../ui/card';
import { ScrollArea } from '../ui/scroll-area';
import { Separator } from '../ui/separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '../ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator } from '../ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import { Progress } from '../ui/progress';
import { Switch } from '../ui/switch';
import { Slider } from '../ui/slider';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { toast } from 'react-hot-toast';

interface ChatInterfaceProps {
  initialConversation?: string;
  sensorData?: any;
  className?: string;
  onSettingsChange?: (settings: IChatSettings) => void;
  onAnalyticsUpdate?: (analytics: IChatAnalytics) => void;
}

export function ChatInterface({
  initialConversation,
  sensorData = {},
  className = '',
  onSettingsChange,
  onAnalyticsUpdate
}: ChatInterfaceProps) {
  // Core chat state
  const {
    messages,
    conversations,
    currentConversation,
    isLoading,
    isConnected,
    currentProvider,
    activeTemplates,
    quickResponses,
    analytics,
    notifications,
    settings,

    // Actions
    sendMessage,
    cancelRequest,
    updateMessage,
    deleteMessage,
    createConversation,
    switchConversation,
    deleteConversation,
    archiveConversation,
    starConversation,
    updateSettings,
    clearChat,
    exportChat,
    importChat,

    // AI Provider management
    testProvider,
    switchProvider,
    getProviderStatus
  } = useChat({ initialConversation, sensorData });

  // UI State
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window === 'undefined' || window.matchMedia('(min-width: 1024px)').matches
  );
  const [showTemplates, setShowTemplates] = useState(false);
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showNotifications, setShowNotifications] = useState(false);
  const [showConversationManager, setShowConversationManager] = useState(false);
  const [messageSearch, setMessageSearch] = useState('');
  const [filteredMessages, setFilteredMessages] = useState(messages);
  const [selectedMessage, setSelectedMessage] = useState<IChatMessage | null>(null);
  const [isTyping, setIsTyping] = useState(false);
  const [typingTimeout, setTypingTimeout] = useState<NodeJS.Timeout | null>(null);

  // Voice features
  const {
    isListening: isVoiceListening,
    transcript: voiceTranscript,
    startListening,
    stopListening,
    isSupported: voiceSupported
  } = useVoiceRecognition({
    onResult: (text) => {
      if (text.trim()) void handleSendMessage(text);
    },
    onError: (error) => {
      toast.error(`Voice recognition error: ${error}`);
    }
  });

  const {
    isSpeaking: voiceSpeaking,
    speak,
    stop: stopSpeaking,
    isSupported: speechSupported
  } = useSpeechSynthesis({
    voice: settings?.features?.enableVoiceOutput ? 'en-US' : undefined,
    rate: 1.0,
    pitch: 1.0
  });

  // Refs
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Effects
  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  useEffect(() => {
    const query = String(messageSearch || '').toLowerCase();
    const filtered = messages.filter(msg => {
      const content = typeof msg.content === 'string' ? msg.content : '';
      const role = typeof msg.role === 'string' ? msg.role : '';
      return content.toLowerCase().includes(query) || role.toLowerCase().includes(query);
    });
    setFilteredMessages(filtered);
  }, [messages, messageSearch]);

  useEffect(() => {
    if (onAnalyticsUpdate && analytics) {
      onAnalyticsUpdate(analytics);
    }
  }, [analytics, onAnalyticsUpdate]);

  useKeyboardShortcuts([
    { key: 'ctrl+/', handler: () => setShowTemplates(!showTemplates) },
    { key: 'ctrl+k', handler: () => setMessageSearch('') },
    { key: 'ctrl+n', handler: () => createNewConversation() },
    { key: 'ctrl+shift+s', handler: () => setShowSettings(!showSettings) },
    { key: 'ctrl+shift+a', handler: () => setShowAnalytics(!showAnalytics) },
    { key: 'escape', handler: () => {
      setShowTemplates(false);
      setShowSettings(false);
      setShowAnalytics(false);
      setShowConversationManager(false);
      setSelectedMessage(null);
    }}
  ]);

  // Debounced search
  const debouncedSearch = useDebounce((searchTerm: string) => {
    setMessageSearch(searchTerm);
  }, 300);

  // Memoized values
  const unreadNotifications = useMemo(() =>
    notifications.filter(n => !n.read).length,
    [notifications]
  );

  const starredConversations = useMemo(() =>
    conversations.filter(c => c.isStarred),
    [conversations]
  );

  const recentConversations = useMemo(() =>
    conversations
      .filter(c => !c.isArchived)
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
      .slice(0, 5),
    [conversations]
  );

  // Handlers
  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleSendMessage = async (content: string, image?: string, attachments?: FileAttachment[]) => {
    if (!content.trim() && !image && !attachments?.length) return;

    setIsTyping(false);
    if (typingTimeout) clearTimeout(typingTimeout);

    await sendMessage(content, image, attachments);

    if (settings?.features?.enableVoiceOutput && speechSupported) {
      // Speak the response when it arrives
    }
  };

  const handleTypingStart = () => {
    if (!isTyping) {
      setIsTyping(true);
    }

    if (typingTimeout) clearTimeout(typingTimeout);
    setTypingTimeout(setTimeout(() => {
      setIsTyping(false);
    }, 1000));
  };

  const handleTemplateSelect = (template: ChatTemplate, variables?: Record<string, any>) => {
    let prompt = template.prompt;

    if (template.variables && variables) {
      template.variables.forEach(variable => {
        const value = variables[variable.name];
        if (value !== undefined) {
          prompt = prompt.replace(`{${variable.name}}`, String(value));
        }
      });
    }

    handleSendMessage(prompt);
  };

  const handleQuickResponse = (response: QuickResponse) => {
    handleSendMessage(response.text);
  };

  const handleVoiceToggle = () => {
    if (isVoiceListening) {
      stopListening();
    } else if (voiceSupported) {
      startListening();
    } else {
      toast.error('Voice recognition is not supported in your browser');
    }
  };

  const handleExportChat = (format: 'json' | 'txt' | 'csv' = 'json') => {
    exportChat(format, currentConversation?.id);
  };

  const handleImportChat = (file: File) => {
    importChat(file);
  };

  const createNewConversation = () => {
    const newConversation = createConversation('New Chat');
    if (newConversation) {
      switchConversation(newConversation.id);
    }
  };

  const handleCopyMessage = async (message: IChatMessage) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(message.content);
      } else {
        const textArea = document.createElement('textarea');
        textArea.value = message.content;
        textArea.setAttribute('readonly', '');
        textArea.style.position = 'fixed';
        textArea.style.opacity = '0';
        document.body.appendChild(textArea);
        textArea.select();
        const copied = document.execCommand('copy');
        document.body.removeChild(textArea);
        if (!copied) throw new Error('Clipboard copy was rejected');
      }
      toast.success('Message copied to clipboard');
    } catch (error) {
      getLogger().warn('unable_to_copy_chat_message', { error: error instanceof Error ? error.message : 'unknown' });
      toast.error('Unable to copy message');
    }
  };

  const handleShareMessage = (message: IChatMessage) => {
    if (navigator.share) {
      void navigator.share({
        title: 'CannaAI Chat Message',
        text: message.content
      }).catch((error: unknown) => {
        if ((error as DOMException)?.name !== 'AbortError') {
          void handleCopyMessage(message);
        }
      });
    } else {
      void handleCopyMessage(message);
    }
  };

  const handleBookmarkMessage = (message: IChatMessage) => {
    const bookmarked = !Boolean(message.metadata?.bookmarked);
    updateMessage(message.id, { metadata: { ...message.metadata, bookmarked } });
    toast.success(bookmarked ? 'Message bookmarked' : 'Bookmark removed');
  };

  const handleRateMessage = (messageId: string, rating: 'up' | 'down') => {
    const message = messages.find((item) => item.id === messageId);
    if (!message) return;
    updateMessage(messageId, { metadata: { ...message.metadata, rating } });
    toast.success('Rating saved');
  };

  const handleFlagMessage = (messageId: string, reason: string) => {
    const message = messages.find((item) => item.id === messageId);
    if (!message) return;
    updateMessage(messageId, { metadata: { ...message.metadata, flaggedReason: reason } });
    toast.success('Message flagged');
  };

  // Render functions
  const renderHeader = () => (
    <div className="border-b border-gray-700 bg-gray-900 p-3 sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center space-x-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSidebarOpen(!sidebarOpen)}
            aria-label={sidebarOpen ? 'Hide chat sidebar' : 'Show chat sidebar'}
            className="text-gray-400 hover:text-white"
          >
            <Menu className="w-4 h-4" />
          </Button>

          <div className="flex items-center space-x-2">
            <Bot className="w-5 h-5 text-emerald-400" />
            <h1 className="text-lg font-semibold text-white">
              {currentConversation?.title || 'AI Cultivation Assistant'}
            </h1>
            {currentConversation?.isStarred && (
              <Star className="w-4 h-4 text-yellow-400 fill-current" />
            )}
          </div>

          <div className="flex items-center space-x-2">
            <Badge
              variant="outline"
              className={`${
                isConnected ? 'bg-green-500/20 border-green-500/50 text-green-400' :
                'bg-red-500/20 border-red-500/50 text-red-400'
              }`}
            >
              {isConnected ? (
                <><Wifi className="w-3 h-3 mr-1" />Connected</>
              ) : (
                <><WifiOff className="w-3 h-3 mr-1" />Offline</>
              )}
            </Badge>

            {currentProvider && (
              <Badge variant="outline" className="bg-blue-500/20 border-blue-500/50 text-blue-400">
                <Brain className="w-3 h-3 mr-1" />
                {currentProvider}
              </Badge>
            )}
          </div>
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
          {/* Search */}
          <div className="relative">
            <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-gray-400" />
            <Input
              placeholder="Search messages..."
              value={messageSearch}
              onChange={(e) => debouncedSearch(e.target.value)}
              className="w-[min(16rem,45vw)] min-w-0 pl-10 bg-gray-800 border-gray-700 text-white"
            />
          </div>

          {/* Voice Toggle */}
          {settings?.features?.enableVoiceInput && voiceSupported && (
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleVoiceToggle}
                    aria-label={isVoiceListening ? 'Stop voice input' : 'Start voice input'}
                    className={`${
                      isVoiceListening ? 'bg-red-500 text-white' : 'text-gray-400 hover:text-white'
                    }`}
                  >
                    {isVoiceListening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>{isVoiceListening ? 'Stop voice input' : 'Start voice input'}</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          )}

          {/* Templates */}
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowTemplates(!showTemplates)}
                  aria-label="Toggle quick templates"
                  className="text-gray-400 hover:text-white"
                >
                  <Hash className="w-4 h-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>Quick Templates</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>

          {/* Notifications */}
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowNotifications(!showNotifications)}
                  aria-label="Show notifications"
                  className="text-gray-400 hover:text-white relative"
                >
                  <AlertTriangle className="w-4 h-4" />
                  {unreadNotifications > 0 && (
                    <span className="absolute -top-1 -right-1 w-2 h-2 bg-red-500 rounded-full" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                <p>{unreadNotifications} notifications</p>
              </TooltipContent>
            </Tooltip>
          </TooltipProvider>

          {/* More Actions */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" aria-label="Open chat actions" className="text-gray-400 hover:text-white">
                <ChevronDown className="w-4 h-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="bg-gray-800 border-gray-700">
              <DropdownMenuItem onClick={() => setShowConversationManager(true)} className="text-gray-200">
                <MessageSquare className="w-4 h-4 mr-2" />
                Conversations
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => setShowAnalytics(true)} className="text-gray-200">
                <BarChart3 className="w-4 h-4 mr-2" />
                Analytics
              </DropdownMenuItem>
              <DropdownMenuSeparator className="bg-gray-700" />
              <DropdownMenuItem onClick={() => handleExportChat('json')} className="text-gray-200">
                <Download className="w-4 h-4 mr-2" />
                Export Chat
              </DropdownMenuItem>
              <DropdownMenuItem onClick={clearChat} className="text-gray-200">
                <Trash2 className="w-4 h-4 mr-2" />
                Clear Chat
              </DropdownMenuItem>
              <DropdownMenuSeparator className="bg-gray-700" />
              <DropdownMenuItem onClick={() => setShowSettings(true)} className="text-gray-200">
                <Settings className="w-4 h-4 mr-2" />
                Settings
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {showNotifications && (
        <div className="absolute right-4 top-16 z-30 w-80 rounded-xl border border-gray-700 bg-gray-800 p-4 shadow-2xl" role="status" aria-label="Notifications panel">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold text-white">Notifications</h2>
            <button type="button" onClick={() => setShowNotifications(false)} aria-label="Close notifications" className="text-sm text-gray-400 hover:text-white">Close</button>
          </div>
          {notifications.length === 0 ? (
            <p className="text-sm text-gray-400">No notifications.</p>
          ) : (
            <div className="space-y-2">{notifications.slice(0, 8).map((notification) => <div key={notification.id} className="rounded-lg bg-gray-900 p-3 text-sm text-gray-300">{notification.message}</div>)}</div>
          )}
        </div>
      )}
    </div>
  );

  const renderMessages = () => (
    <ScrollArea className="flex-1 p-4">
      <div className="space-y-4 max-w-4xl mx-auto">
        {filteredMessages.length === 0 ? (
          <div className="text-center py-12">
            <Bot className="w-16 h-16 mx-auto mb-4 text-gray-500" />
            <h3 className="text-xl font-semibold text-gray-300 mb-2">
              Welcome to CannaAI Chat
            </h3>
            <p className="text-gray-500 mb-6">
              Your AI-powered cultivation assistant is ready to help
            </p>

            {activeTemplates.length > 0 && (
              <div className="space-y-3">
                <p className="text-sm text-gray-400">Quick start with a template:</p>
                <div className="flex flex-wrap gap-2 justify-center">
                  {activeTemplates.slice(0, 3).map(template => (
                    <Button
                      key={template.id}
                      variant="outline"
                      size="sm"
                      onClick={() => handleTemplateSelect(template)}
                      className="border-gray-600 text-gray-300 hover:bg-gray-800"
                    >
                      {template.name}
                    </Button>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : (
          filteredMessages.map((message) => (
            <ChatMessage
              key={message.id}
              message={message}
              onCopy={handleCopyMessage}
              onShare={handleShareMessage}
              onBookmark={handleBookmarkMessage}
              onRate={handleRateMessage}
              onFlag={handleFlagMessage}
              onEdit={(messageId, content) => updateMessage(messageId, { content })}
              onDelete={deleteMessage}
              onSelect={setSelectedMessage}
              isSelected={selectedMessage?.id === message.id}
              onSpeak={settings?.features?.enableVoiceOutput ? speak : undefined}
            />
          ))
        )}

        {isLoading && (
          <div className="flex justify-start">
            <div className="bg-gray-800 border border-gray-700 rounded-lg p-3 max-w-[80%]">
              <div className="flex items-center space-x-2">
                <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
                <span className="text-gray-300">AI is thinking...</span>
              </div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>
    </ScrollArea>
  );

  return (
    <div className={`relative flex min-h-0 min-w-0 h-full overflow-hidden bg-gray-900 ${className}`}>
      {/* Sidebar */}
      <AnimatePresence>
        {sidebarOpen && (
          <motion.div
            initial={{ width: 0 }}
            animate={{ width: 320 }}
            exit={{ width: 0 }}
            className="absolute inset-y-0 left-0 z-30 w-[min(20rem,85vw)] max-w-[85vw] bg-gray-800 border-r border-gray-700 shadow-2xl md:relative md:inset-auto md:z-auto md:max-w-none md:shadow-none"
          >
            <ChatSidebar
              conversations={conversations}
              currentConversationId={currentConversation?.id}
              recentConversations={recentConversations}
              starredConversations={starredConversations}
              quickResponses={quickResponses}
              onConversationSelect={switchConversation}
              onNewConversation={createNewConversation}
              onQuickResponse={handleQuickResponse}
              onArchive={(id) => archiveConversation(id)}
              onDelete={(id) => deleteConversation(id)}
              onStar={(id) => starConversation(id)}
              onExport={handleExportChat}
              onImport={handleImportChat}
              onSettingsClick={() => setShowSettings(true)}
              onAnalyticsClick={() => setShowAnalytics(true)}
              analytics={analytics}
              settings={settings}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Chat Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {renderHeader()}
        {renderMessages()}

        <ChatInput
          onSend={handleSendMessage}
          onCancel={cancelRequest}
          onTypingStart={handleTypingStart}
          isLoading={isLoading}
          isVoiceEnabled={settings?.features?.enableVoiceInput}
          isListening={isVoiceListening}
          onVoiceToggle={handleVoiceToggle}
          templates={activeTemplates}
          onTemplateSelect={handleTemplateSelect}
          placeholder="Ask me anything about cannabis cultivation..."
          className="border-t border-gray-700 bg-gray-900 p-4"
        />
      </div>

      {/* Templates Panel */}
      <AnimatePresence>
        {showTemplates && (
          <ChatTemplates
            templates={activeTemplates}
            onTemplateSelect={handleTemplateSelect}
            onClose={() => setShowTemplates(false)}
            className="fixed right-4 top-20 w-80 bg-gray-800 border border-gray-700 rounded-lg shadow-xl"
          />
        )}
      </AnimatePresence>

      {/* Settings Modal */}
      <Dialog open={showSettings} onOpenChange={setShowSettings}>
        <DialogContent className="bg-gray-800 border-gray-700 text-white max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold">Chat Settings</DialogTitle>
          </DialogHeader>
          <ChatSettings
            settings={settings}
            onSettingsChange={updateSettings}
            onSettingsChangeComplete={(newSettings) => {
              setShowSettings(false);
              onSettingsChange?.(newSettings);
              toast.success('Settings saved successfully');
            }}
          />
        </DialogContent>
      </Dialog>

      {/* Analytics Modal */}
      <Dialog open={showAnalytics} onOpenChange={setShowAnalytics}>
        <DialogContent className="bg-gray-800 border-gray-700 text-white max-w-6xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold">Chat Analytics</DialogTitle>
          </DialogHeader>
          <ChatAnalytics
            analytics={analytics}
            conversations={conversations}
            messages={messages}
            onClose={() => setShowAnalytics(false)}
          />
        </DialogContent>
      </Dialog>

      {/* Conversation Manager Modal */}
      <Dialog open={showConversationManager} onOpenChange={setShowConversationManager}>
        <DialogContent className="bg-gray-800 border-gray-700 text-white max-w-4xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold">Conversation Manager</DialogTitle>
          </DialogHeader>
          <ConversationManager
            conversations={conversations}
            currentConversationId={currentConversation?.id}
            onConversationSelect={switchConversation}
            onConversationDelete={deleteConversation}
            onConversationArchive={archiveConversation}
            onConversationStar={starConversation}
            onImportChat={handleImportChat}
            onExportChat={handleExportChat}
            onClose={() => setShowConversationManager(false)}
          />
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default ChatInterface;
