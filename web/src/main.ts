import './styles/index.css';
import { mount } from './ui/mount';

void mount(document.querySelector<HTMLCanvasElement>('#city')!, document.querySelector<HTMLElement>('#ui')!, async (canvas) => {
  const { CityView } = await import('./render/CityView');
  return new CityView(canvas);
});
