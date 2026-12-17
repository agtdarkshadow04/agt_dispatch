import { useEffect, useRef } from 'react';
import { deleteMyImage, listMyImages } from '../lib/imageApi';
import type { MemberImage } from '../lib/imageApi';
import type { Translations } from '../translations';
import { ImageBrowser } from './ImageList';
import type { ImageListItem } from './ImageList';

interface MyImagesPageProps {
  translations: Translations;
  locale: string;
  offsetMinutes: number;
}

const toItem = (image: MemberImage): ImageListItem => ({
  id: image.id, src: image.url, mimeType: image.mimeType, sizeBytes: image.sizeBytes, width: image.width, height: image.height,
  createdAt: image.createdAt, unusedSince: image.unusedSince, uses: image.uses, useCount: null,
});

/**
 * My images (`?page=images`, #9, UPL-5): the member's own uploads, with the uses they may read. They delete an image
 * while it is unused or used only in articles they created (`409 image_in_use` otherwise, only the Admin can then),
 * while `uploads.membersManage` is on (`403 member_images_closed` otherwise).
 */
export function MyImagesPage({ translations: t, locale, offsetMinutes }: MyImagesPageProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);
  return (
    <section className="images-page" aria-labelledby="images-title">
      <h1 id="images-title" ref={headingRef} tabIndex={-1}>{t.myImages}</h1>
      <p>{t.myImagesIntro}</p>
      <ImageBrowser translations={t} locale={locale} offsetMinutes={offsetMinutes} headingId="images-title"
        load={listMyImages} toItem={toItem} remove={deleteMyImage} linkHref={(url) => url} empty={t.noImages} />
    </section>
  );
}
