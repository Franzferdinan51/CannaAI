import React, { useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Database } from 'lucide-react';
import { ExportWizard } from './ExportWizard';
import { ImportWizard } from './ImportWizard';
import { BackupRestoreWizard } from './BackupRestoreWizard';

export default function DataTools() {
  const [tab, setTab] = useState('export');
  return (
    <div className="p-6 space-y-6 text-white">
      <div>
        <h1 className="text-3xl font-bold flex items-center gap-3">
          <Database className="h-8 w-8 text-emerald-400" /> Data tools
        </h1>
        <p className="text-slate-400 mt-1">Export, import, and back up the CannaAI database.</p>
      </div>
      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList>
          <TabsTrigger value="export">Export</TabsTrigger>
          <TabsTrigger value="import">Import</TabsTrigger>
          <TabsTrigger value="backup">Backup &amp; restore</TabsTrigger>
        </TabsList>
        <TabsContent value="export"><ExportWizard /></TabsContent>
        <TabsContent value="import"><ImportWizard /></TabsContent>
        <TabsContent value="backup"><BackupRestoreWizard /></TabsContent>
      </Tabs>
    </div>
  );
}
