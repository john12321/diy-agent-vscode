import * as vscode from "vscode";
import { ChatViewProvider } from "./chatViewProvider";

export function activate(context: vscode.ExtensionContext) {
  const provider = new ChatViewProvider(context.extensionUri);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("diy-agent.chatView", provider),
    provider,
    vscode.commands.registerCommand("diy-agent.focus", () => {
      vscode.commands.executeCommand("diy-agent.chatView.focus");
    })
  );
}

export function deactivate() {}
