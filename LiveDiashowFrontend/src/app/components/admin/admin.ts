import { Component, OnDestroy, OnInit, signal } from '@angular/core';
import { DatePipe } from '@angular/common';
import { HttpEventType } from '@angular/common/http';
import { HttpService } from '../../services/http-service';
import { Image, ImageSummary } from '../../models/Image';

@Component({
  imports: [DatePipe],
  selector: 'app-admin',
  styleUrl: './admin.css',
  templateUrl: './admin.html',
})
export class Admin implements OnInit, OnDestroy {
  readonly images = signal<Image[]>([]);
  readonly message = signal('');
  readonly busyIds = signal<string[]>([]);
  readonly initialLoading = signal(true);
  readonly failedImageIds = signal<string[]>([]);
  readonly imageProgress = signal<Record<string, number | null>>({});
  private refreshTimer?: number;
  private requestInFlight = false;
  private destroyed = false;
  private cursorId: string | null = null;
  private imageRequestQueue: ImageSummary[] = [];
  private readonly loadingImageIds = new Set<string>();
  private readonly loadedImageUrls = new Set<string>();
  private readonly maxConcurrentImageRequests = 4;

  constructor(private readonly http: HttpService) {}

  ngOnInit(): void {
    this.refreshImages(true);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    if (this.refreshTimer !== undefined) window.clearInterval(this.refreshTimer);
    this.loadedImageUrls.forEach(url => URL.revokeObjectURL(url));
  }

  private refreshImages(reportError: boolean): void {
    if (this.destroyed || this.requestInFlight) return;
    if (this.refreshTimer !== undefined) window.clearTimeout(this.refreshTimer);
    this.requestInFlight = true;
    const request = this.cursorId === null
      ? this.http.adminImages()
      : this.http.newAdminImages(this.cursorId);
    request.subscribe({
      next: images => {
        this.initialLoading.set(false);
        if (this.cursorId === null) {
          const sortedImages = [...images].sort((a, b) => new Date(b.creationDate).getTime() - new Date(a.creationDate).getTime());
          this.images.set(sortedImages.map(image => ({ ...image, data: '' })));
          this.queueImageRequests(sortedImages);
        } else if (images.length) {
          const knownIds = new Set(this.images().map(image => image.id));
          const newImages = images.filter(image => !knownIds.has(image.id));
          this.images.update(current => [...current, ...newImages.map(image => ({ ...image, data: '' }))]
            .sort((a, b) => new Date(b.creationDate).getTime() - new Date(a.creationDate).getTime()));
          this.queueImageRequests(newImages);
        }
        if (this.cursorId === null && images.length) this.cursorId = images[0].id;
        else if (images.length) {
          const newest = images.reduce((latest, image) => new Date(image.creationDate) > new Date(latest.creationDate) ? image : latest);
          this.cursorId = newest.id;
        }
      },
      error: () => {
        this.initialLoading.set(false);
        if (reportError) this.message.set('Bilder konnten nicht geladen werden.');
        this.finishRefresh();
      },
      complete: () => this.finishRefresh(),
    });
  }

  private queueImageRequests(images: ImageSummary[]): void {
    const alreadyQueued = new Set(this.imageRequestQueue.map(image => image.id));
    const newRequests = images
      .filter(image => !this.loadingImageIds.has(image.id) && !alreadyQueued.has(image.id))
      .sort((a, b) => new Date(b.creationDate).getTime() - new Date(a.creationDate).getTime());
    if (newRequests.length) {
      this.imageRequestQueue.push(...newRequests);
    }
    this.loadNextImages();
  }

  private finishImageRequest(imageId: string, failed: boolean): void {
    this.loadingImageIds.delete(imageId);
    if (failed) this.failedImageIds.update(ids => [...ids, imageId]);
  }

  private loadNextImages(): void {
    while (!this.destroyed
      && this.loadingImageIds.size < this.maxConcurrentImageRequests
      && this.imageRequestQueue.length) {
      const image = this.imageRequestQueue.shift()!;
      this.loadingImageIds.add(image.id);
      this.imageProgress.update(progress => ({ ...progress, [image.id]: null }));
      this.http.adminImageData(image.id).subscribe({
        next: event => {
          if (event.type === HttpEventType.DownloadProgress) {
            this.imageProgress.update(progress => ({
              ...progress,
              [image.id]: event.total ? Math.min(100, Math.round(event.loaded / event.total * 100)) : null,
            }));
          } else if (event.type === HttpEventType.Response && event.body) {
            const imageUrl = URL.createObjectURL(event.body);
            this.loadedImageUrls.add(imageUrl);
            this.images.update(images => images.map(item => item.id === image.id ? { ...item, data: imageUrl } : item));
          }
        },
        error: () => {
          this.finishImageRequest(image.id, true);
          this.message.set('Ein Bild konnte nicht geladen werden.');
          this.loadNextImages();
        },
        complete: () => {
          if (this.loadingImageIds.has(image.id)) this.finishImageRequest(image.id, false);
          this.loadNextImages();
        },
      });
    }
  }

  private finishRefresh(): void {
    this.requestInFlight = false;
    if (!this.destroyed) this.refreshTimer = window.setTimeout(() => this.refreshImages(false), 3000);
  }

  exclude(image: Image): void {
    this.setExcluded(image, true);
  }

  include(image: Image): void {
    this.setExcluded(image, false);
  }

  imageUrl(id: string): string {
    return this.http.imageFileUrl(id);
  }

  private setExcluded(image: Image, excluded: boolean): void {
    this.busyIds.update(ids => [...ids, image.id]);
    const request = excluded ? this.http.excludeImage(image.id) : this.http.includeImage(image.id);
    request.subscribe({
      next: () => {
        this.images.update(images => images.map(item => item.id === image.id ? { ...item, excluded } : item));
        this.busyIds.update(ids => ids.filter(id => id !== image.id));
      },
      error: () => {
        this.message.set('Bild konnte nicht ausgeschlossen werden.');
        this.busyIds.update(ids => ids.filter(id => id !== image.id));
      },
    });
  }

  async uploadFiles(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    if (!files.length) return;
    this.message.set('');
    try {
      for (const file of files) {
        const data = await this.readFile(file);
        await new Promise<void>((resolve, reject) => this.http.postImage(data).subscribe({ next: () => resolve(), error: reject }));
      }
      this.refreshImages(false);
    } catch {
      this.message.set('Ein oder mehrere Bilder konnten nicht hochgeladen werden.');
    } finally {
      input.value = '';
    }
  }

  private readFile(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject();
      reader.onerror = () => reject();
      reader.readAsDataURL(file);
    });
  }
}
