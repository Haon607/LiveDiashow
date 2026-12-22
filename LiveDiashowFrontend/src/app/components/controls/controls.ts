import { Component, signal } from '@angular/core';
import { HttpService } from '../../services/http-service';
import { Router } from '@angular/router';
import { HttpEventType } from '@angular/common/http';

@Component({
  imports: [],
  selector: 'app-controls',
  styleUrl: './controls.css',
  templateUrl: './controls.html',
})
export class Controls {
  readonly message = signal('');
  readonly exporting = signal(false);
  readonly exportProgress = signal<number | null>(null);

  constructor(private readonly http: HttpService, private readonly router: Router) { }

  async beginDiashow(timing: string): Promise<void> {
    this.message.set('');
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      }
    } catch {
      this.message.set('Der Vollbildmodus konnte nicht gestartet werden.');
    }
    await this.router.navigateByUrl('/diashow/' + timing);
  }

  exportDiashow(): void {
    this.message.set('');
    this.exporting.set(true);
    this.exportProgress.set(null);
    this.http.export().subscribe({
      next: (event) => {
        if (event.type === HttpEventType.DownloadProgress) {
          this.exportProgress.set(event.total ? Math.round(event.loaded / event.total * 100) : null);
        }
        if (event.type !== HttpEventType.Response || !event.body) return;
        const archive = event.body;
        const url = URL.createObjectURL(archive);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'livediashow-images.zip';
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        this.exporting.set(false);
        this.exportProgress.set(null);
      },
      error: () => {
        this.exporting.set(false);
        this.exportProgress.set(null);
        this.message.set('Export konnte nicht gestartet werden.');
      },
    });
  }

}
