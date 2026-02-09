import * as vscode from "vscode";
import Anthropic from "@anthropic-ai/sdk";
import { marked } from "marked";
import sanitizeHtml from "sanitize-html";

export class ChatViewProvider
  implements vscode.WebviewViewProvider, vscode.Disposable
{
  private _view?: vscode.WebviewView;
  private conversation: Anthropic.MessageParam[] = [];
  private client?: Anthropic;
  private readonly _disposables: vscode.Disposable[] = [];

  constructor(private readonly _extensionUri: vscode.Uri) {}

  public dispose(): void {
    for (const d of this._disposables) {
      d.dispose();
    }
    this._disposables.length = 0;
  }

  public resolveWebviewView(
    webviewView: vscode.WebviewView,
    _context: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ) {
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this._extensionUri]
    };

    webviewView.webview.html = this._getHtmlForWebview();

    this._initializeClient();

    this._disposables.push(
      webviewView.webview.onDidReceiveMessage(async data => {
        switch (data.type) {
          case "sendMessage":
            await this._handleUserMessage(data.message);
            break;
          case "clearChat":
            this.conversation = [];
            this._view?.webview.postMessage({ type: "chatCleared" });
            break;
        }
      }),
      vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration("diy-agent.anthropicApiKey")) {
          this._initializeClient();
        }
      }),
      webviewView.onDidDispose(() => this.dispose())
    );
  }

  private _initializeClient() {
    const config = vscode.workspace.getConfiguration("diy-agent");
    const apiKey =
      config.get<string>("anthropicApiKey") || process.env.ANTHROPIC_API_KEY;

    if (!apiKey) {
      vscode.window
        .showErrorMessage(
          "Anthropic API key not found. Set it in Settings (search 'DIY Agent') or as ANTHROPIC_API_KEY env var.",
          "Open Settings"
        )
        .then(selection => {
          if (selection === "Open Settings") {
            vscode.commands.executeCommand(
              "workbench.action.openSettings",
              "diy-agent.anthropicApiKey"
            );
          }
        });
      return;
    }

    this.client = new Anthropic({ apiKey });
  }

  private async _handleUserMessage(message: string) {
    if (!this.client) {
      this._initializeClient();
    }
    if (!this.client || !this._view) {
      return;
    }

    // Show the user message in the UI
    this._view.webview.postMessage({
      type: "userMessage",
      message
    });

    this.conversation.push({
      role: "user",
      content: message
    });

    // Show a "thinking" indicator
    this._view.webview.postMessage({
      type: "assistantMessageStart"
    });

    try {
      const response = await this.client.messages.create({
        model: "claude-sonnet-4-20250514",
        max_tokens: 4096,
        system:
          "You are a helpful assistant embedded in a VS Code extension. Keep answers concise and relevant to coding tasks.",
        messages: this.conversation
      });

      const assistantContent = response.content;

      this.conversation.push({
        role: "assistant",
        content: assistantContent
      });

      // Extract text blocks from the response
      const textContent = assistantContent
        .filter((block): block is Anthropic.TextBlock => block.type === "text")
        .map(block => block.text)
        .join("\n");

      const renderedHtml = this._renderMarkdown(textContent);

      this._view.webview.postMessage({
        type: "assistantMessage",
        message: renderedHtml,
        isHtml: true
      });
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : "Unknown error";
      this._view.webview.postMessage({
        type: "error",
        message: `Error: ${errorMessage}`
      });
    } finally {
      this._view?.webview.postMessage({ type: "enableInput" });
    }
  }

  private _getHtmlForWebview(): string {
    const nonce = this._getNonce();
    const csp = [
      "default-src 'none'",
      `img-src ${this._view?.webview.cspSource} https: data:`,
      `style-src ${this._view?.webview.cspSource} 'unsafe-inline'`,
      `font-src ${this._view?.webview.cspSource} https:`,
      `script-src 'nonce-${nonce}'`
    ].join("; ");

    return /*html*/ `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>DIY Agent</title>
    <meta http-equiv="Content-Security-Policy" content="${csp}">
    <style>
        body {
            padding: 0;
            margin: 0;
            height: 100vh;
            display: flex;
            flex-direction: column;
            font-family: var(--vscode-font-family);
            font-size: var(--vscode-font-size);
            color: var(--vscode-foreground);
            background-color: var(--vscode-editor-background);
        }

        #chat-container {
            flex: 1;
            overflow-y: auto;
            padding: 16px;
            display: flex;
            flex-direction: column;
            gap: 12px;
        }

        .message {
            padding: 8px 12px;
            border-radius: 4px;
            max-width: 85%;
            word-wrap: break-word;
            line-height: 1.4;
        }

        .user-message {
            background-color: var(--vscode-input-background);
            align-self: flex-end;
            margin-left: auto;
            white-space: pre-wrap;
        }

        .assistant-message {
            background-color: var(--vscode-editor-inactiveSelectionBackground);
            align-self: flex-start;
        }

        .assistant-message h1,
        .assistant-message h2,
        .assistant-message h3,
        .assistant-message h4,
        .assistant-message h5,
        .assistant-message h6 {
          margin: 8px 0 6px;
          line-height: 1.25;
        }

        .assistant-message p {
          margin: 6px 0;
        }

        .assistant-message ul,
        .assistant-message ol {
          margin: 6px 0 6px 20px;
          padding: 0;
        }

        .assistant-message li {
          margin: 4px 0;
        }

        .assistant-message code {
          background-color: var(--vscode-textCodeBlock-background);
          padding: 1px 4px;
          border-radius: 3px;
          font-family: var(--vscode-editor-font-family);
          font-size: 0.95em;
        }

        .assistant-message pre {
          background-color: var(--vscode-textCodeBlock-background);
          padding: 10px;
          border-radius: 4px;
          overflow-x: auto;
        }

        .assistant-message pre code {
          background: transparent;
          padding: 0;
          border-radius: 0;
        }

        .assistant-message blockquote {
          margin: 6px 0;
          padding: 6px 12px;
          border-left: 3px solid var(--vscode-textBlockQuote-border);
          color: var(--vscode-textBlockQuote-foreground);
          background-color: var(--vscode-textBlockQuote-background);
        }

        .assistant-message table {
          border-collapse: collapse;
          margin: 8px 0;
          width: 100%;
        }

        .assistant-message th,
        .assistant-message td {
          border: 1px solid var(--vscode-panel-border);
          padding: 6px 8px;
          text-align: left;
        }

        .assistant-message a {
          color: var(--vscode-textLink-foreground);
        }

        .assistant-message a:hover {
          color: var(--vscode-textLink-activeForeground);
        }

        .error-message {
            background-color: var(--vscode-inputValidation-errorBackground);
            color: var(--vscode-inputValidation-errorForeground);
            align-self: flex-start;
        }

        .streaming {
            opacity: 0.7;
        }

        #input-container {
            padding: 12px;
            background-color: var(--vscode-editor-background);
            border-top: 1px solid var(--vscode-panel-border);
            display: flex;
            gap: 8px;
        }

        #message-input {
            flex: 1;
            background-color: var(--vscode-input-background);
            color: var(--vscode-input-foreground);
            border: 1px solid var(--vscode-input-border);
            padding: 8px;
            border-radius: 2px;
            font-family: inherit;
            font-size: inherit;
        }

        #message-input:focus {
            outline: 1px solid var(--vscode-focusBorder);
        }

        button {
            background-color: var(--vscode-button-background);
            color: var(--vscode-button-foreground);
            border: none;
            padding: 8px 16px;
            border-radius: 2px;
            cursor: pointer;
            font-family: inherit;
        }

        button:hover {
            background-color: var(--vscode-button-hoverBackground);
        }

        button:disabled {
            opacity: 0.5;
            cursor: not-allowed;
        }

        #clear-btn {
            background-color: var(--vscode-button-secondaryBackground);
            color: var(--vscode-button-secondaryForeground);
        }

        #clear-btn:hover {
            background-color: var(--vscode-button-secondaryHoverBackground);
        }
    </style>
</head>
<body>
    <div id="chat-container"></div>
    <div id="input-container">
        <input
            type="text"
            id="message-input"
            placeholder="Type your message..."
            autocomplete="off"
        />
        <button id="send-btn">Send</button>
        <button id="clear-btn">Clear</button>
    </div>

    <script nonce="${nonce}">
        const vscode = acquireVsCodeApi();
        const chatContainer = document.getElementById('chat-container');
        const messageInput = document.getElementById('message-input');
        const sendBtn = document.getElementById('send-btn');
        const clearBtn = document.getElementById('clear-btn');

        function addMessage(text, className) {
            const div = document.createElement('div');
            div.className = 'message ' + className;
            div.textContent = text;
            chatContainer.appendChild(div);
            chatContainer.scrollTop = chatContainer.scrollHeight;
            return div;
        }

        function sendMessage() {
            const message = messageInput.value.trim();
            if (!message) return;
            vscode.postMessage({ type: 'sendMessage', message });
            messageInput.value = '';
            sendBtn.disabled = true;
        }

        sendBtn.addEventListener('click', sendMessage);

        messageInput.addEventListener('keypress', (e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
            }
        });

        clearBtn.addEventListener('click', () => {
            vscode.postMessage({ type: 'clearChat' });
            chatContainer.innerHTML = '';
        });

        let currentStreamingMessage = null;

        window.addEventListener('message', (event) => {
            const msg = event.data;

            switch (msg.type) {
                case 'userMessage':
                    addMessage(msg.message, 'user-message');
                    break;

                case 'assistantMessageStart':
                    currentStreamingMessage = addMessage('Thinking...', 'assistant-message streaming');
                    break;

                case 'assistantMessage':
                    if (currentStreamingMessage) {
                    if (msg.isHtml) {
                      currentStreamingMessage.innerHTML = msg.message;
                    } else {
                      currentStreamingMessage.textContent = msg.message;
                    }
                        currentStreamingMessage.classList.remove('streaming');
                        currentStreamingMessage = null;
                         // Scroll to bottom after update
                        chatContainer.scrollTop = chatContainer.scrollHeight;
                    } else {
                    if (msg.isHtml) {
                      const div = addMessage('', 'assistant-message');
                      div.innerHTML = msg.message;
                    } else {
                      addMessage(msg.message, 'assistant-message');
                    }
                    }
                    sendBtn.disabled = false;
                    break;

                case 'error':
                    if (currentStreamingMessage) {
                        currentStreamingMessage.remove();
                        currentStreamingMessage = null;
                    }
                    addMessage(msg.message, 'error-message');
                    sendBtn.disabled = false;
                    break;

                case 'enableInput':
                    sendBtn.disabled = false;
                    break;

                case 'chatCleared':
                    chatContainer.innerHTML = '';
                    break;
            }
        });

        messageInput.focus();
    </script>
</body>
</html>`;
  }

  private _getNonce(): string {
    const chars =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    let nonce = "";
    for (let i = 0; i < 32; i += 1) {
      nonce += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    return nonce;
  }

  private _renderMarkdown(markdownText: string): string {
    const rawHtml = marked.parse(markdownText, {
      async: false,
      gfm: true,
      breaks: true
    });

    return this._sanitizeHtml(rawHtml);
  }

  private _sanitizeHtml(html: string): string {
    return sanitizeHtml(html, {
      allowedTags: [
        // Headings
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        // Block elements
        "p",
        "div",
        "blockquote",
        "pre",
        "hr",
        "br",
        // Lists
        "ul",
        "ol",
        "li",
        // Inline elements
        "a",
        "strong",
        "b",
        "em",
        "i",
        "code",
        "span",
        "del",
        "s",
        "sub",
        "sup",
        // Tables
        "table",
        "thead",
        "tbody",
        "tfoot",
        "tr",
        "th",
        "td",
        // Images (for markdown images)
        "img",
        // Details/summary
        "details",
        "summary"
      ],
      allowedAttributes: {
        a: ["href", "title", "target", "rel"],
        img: ["src", "alt", "title", "width", "height"],
        code: ["class"],
        span: ["class"],
        pre: ["class"],
        th: ["align"],
        td: ["align"]
      },
      allowedSchemes: ["http", "https", "mailto"],
      // Ensure links from markdown open safely
      transformTags: {
        a: sanitizeHtml.simpleTransform("a", {
          target: "_blank",
          rel: "noopener noreferrer"
        })
      }
    });
  }
}
